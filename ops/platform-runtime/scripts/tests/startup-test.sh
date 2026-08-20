#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
test_dir="$(mktemp -d /tmp/topomare-platform-runtime-startup-test.XXXXXX)"
fixture_env="${test_dir}/runtime.env"
secret_dir="${test_dir}/secrets"
generated_dir="${test_dir}/generated"
config_dir="${test_dir}/config"
data_dir="${test_dir}/postgres"
media_data_dir="${test_dir}/media"
sentinel="${test_dir}/postgres-initialize-once"
test_suffix="$(printf '%s' "${test_dir##*.}" | tr '[:upper:]' '[:lower:]')"
project_name="topomare-startup-test-${test_suffix}"
postgres_image="${TOPOMARE_RUNTIME_STARTUP_TEST_POSTGRES_IMAGE:-postgis/postgis:16-3.4}"
operator_image="${TOPOMARE_RUNTIME_STARTUP_TEST_OPERATOR_IMAGE:-topomare-platform-operator:runtime-target-test}"

[[ "${EUID}" -eq 0 ]] || {
  printf 'error: startup test must run as root to exercise production numeric ownership\n' >&2
  exit 1
}

cleanup() {
  if [[ -f "${fixture_env}" ]]; then
    docker compose --env-file "${fixture_env}" --file "${runtime_dir}/compose.yaml" \
      --profile initialize --profile operator down --remove-orphans --volumes \
      >/dev/null 2>&1 || true
  fi
  if command -v restorecon >/dev/null 2>&1; then
    restorecon -F -- "${runtime_dir}/postgres-init.sh" \
      "${runtime_dir}/provision-service-database-roles.sql" \
      "${runtime_dir}/../media-retention-worker/provision-database-access.sql" \
      "${runtime_dir}/scripts/provision-media-retention-access.sh" \
      "${runtime_dir}/scripts/provision-service-database-roles.sh" \
      "${runtime_dir}/provision-runtime-access.sql" >/dev/null 2>&1 || true
  fi
  find "${test_dir}" -depth -delete
}
trap cleanup EXIT

require_status() {
  local expected="$1"
  shift
  local actual
  set +e
  "$@" >/dev/null 2>"${test_dir}/expected-failure.log"
  actual=$?
  set -e
  [[ "${actual}" -eq "${expected}" ]] || {
    printf 'expected exit %s, got %s from:' "${expected}" "${actual}" >&2
    printf ' %q' "$@" >&2
    printf '\n' >&2
    sed -n '1,120p' "${test_dir}/expected-failure.log" >&2
    exit 1
  }
}

wait_for_database() {
  local container_id state
  container_id="$(docker compose --env-file "${fixture_env}" --file "${runtime_dir}/compose.yaml" \
    ps --quiet database)"
  [[ -n "${container_id}" ]] || {
    printf 'database container is absent\n' >&2
    exit 1
  }
  for attempt in {1..60}; do
    state="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "${container_id}")"
    [[ "${state}" == healthy ]] && return 0
    if [[ "${state}" == exited || "${state}" == dead || "${attempt}" == 60 ]]; then
      docker logs --tail 200 "${container_id}" >&2
      return 1
    fi
    sleep 1
  done
}

runtime_compose() {
  TOPOMARE_RUNTIME_TEST_DISPOSABLE=1 TOPOMARE_PLATFORM_ENV_FILE="${fixture_env}" \
    "${runtime_dir}/scripts/compose.sh" "$@"
}

mkdir -m 0700 -- "${secret_dir}" "${generated_dir}" "${config_dir}"
owner_password='startup-owner-password-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
runtime_password='startup-runtime-password-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
catalog_password='startup-catalog-password-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
mergin_password='startup-mergin-password-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
keycloak_password='startup-keycloak-password-xxxxxxxxxxxxxxxxxxxxxxxxxxxx'
secret_names=(
  postgres-owner-password postgres-owner-password-operator runtime-database-password
  catalog-database-password
  mergin-worker-database-password
  keycloak-database-password-init keycloak-database-password-runtime owner-database-url
  runtime-database-url catalog-database-url keycloak-bootstrap-admin-password hub-oidc-client-secret
  gallery-oidc-client-secret catalog-oidc-client-secret rockdev-oidc-client-secret
  operator-console-oidc-client-secret climbing-ingest-oidc-client-secret
  drawpile-signing-private.pem rockdev-media-gateway-token
  media-gateway-service-token media-gateway-retention-service-token
  media-gateway-mergin-import-token media-gateway-mergin-protected-promotion-token
  media-gateway-drawpile-export-write-token
  media-gateway-catalog-source-read-token
  media-gateway-catalog-copy-token catalog-media-gateway-copy-token
  media-gateway-capability-hmac-key media-retention-database-password
  media-retention-database-url media-retention-gateway-token
)
for name in "${secret_names[@]}"; do
  printf '%s\n' "startup-${name}-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" >"${secret_dir}/${name}"
done
cp -- "${secret_dir}/rockdev-media-gateway-token" \
  "${secret_dir}/media-gateway-service-token"
cp -- "${secret_dir}/media-gateway-retention-service-token" \
  "${secret_dir}/media-retention-gateway-token"
cp -- "${secret_dir}/media-gateway-catalog-copy-token" \
  "${secret_dir}/catalog-media-gateway-copy-token"
printf 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' | base64 >"${secret_dir}/media-gateway-capability-hmac-key"
printf '%s\n' "${owner_password}" >"${secret_dir}/postgres-owner-password"
printf '%s\n' "${owner_password}" >"${secret_dir}/postgres-owner-password-operator"
printf '%s\n' "${runtime_password}" >"${secret_dir}/runtime-database-password"
printf '%s\n' "${catalog_password}" >"${secret_dir}/catalog-database-password"
printf '%s\n' "${mergin_password}" >"${secret_dir}/mergin-worker-database-password"
printf '%s\n' "${keycloak_password}" >"${secret_dir}/keycloak-database-password-init"
printf '%s\n' "${keycloak_password}" >"${secret_dir}/keycloak-database-password-runtime"
printf 'postgresql://topomare_owner:%s@database:5432/topomare\n' "${owner_password}" \
  >"${secret_dir}/owner-database-url"
printf 'postgresql://topomare_runtime:%s@database:5432/topomare\n' "${runtime_password}" \
  >"${secret_dir}/runtime-database-url"
printf 'postgresql://topomare_catalog_publisher:%s@database:5432/topomare\n' \
  "${catalog_password}" >"${secret_dir}/catalog-database-url"
retention_password='startup-retention-password-xxxxxxxxxxxxxxxxxxxxxxxxxx'
printf '%s\n' "${retention_password}" >"${secret_dir}/media-retention-database-password"
printf 'postgresql://topomare_media_retention_worker:%s@database:5432/topomare\n' \
  "${retention_password}" >"${secret_dir}/media-retention-database-url"
printf '{}\n' >"${generated_dir}/topomare-realm.json"
printf '{}\n' >"${config_dir}/applications.json"
chmod 0600 "${secret_dir}"/* "${generated_dir}/topomare-realm.json" \
  "${config_dir}/applications.json"
chown 999:999 "${secret_dir}/postgres-owner-password" \
  "${secret_dir}/runtime-database-password" \
  "${secret_dir}/catalog-database-password" \
  "${secret_dir}/mergin-worker-database-password" \
  "${secret_dir}/keycloak-database-password-init"
chown 1000:1000 "${secret_dir}/keycloak-database-password-runtime" \
  "${secret_dir}/keycloak-bootstrap-admin-password" \
  "${generated_dir}/topomare-realm.json"
chown 10001:10001 "${secret_dir}/postgres-owner-password-operator" \
  "${secret_dir}/owner-database-url" "${secret_dir}/runtime-database-url" \
  "${secret_dir}/catalog-database-url" \
  "${secret_dir}/hub-oidc-client-secret" "${secret_dir}/gallery-oidc-client-secret" \
  "${secret_dir}/catalog-oidc-client-secret" "${secret_dir}/rockdev-oidc-client-secret" \
  "${secret_dir}/operator-console-oidc-client-secret" \
  "${secret_dir}/climbing-ingest-oidc-client-secret" \
  "${secret_dir}/drawpile-signing-private.pem" "${secret_dir}/rockdev-media-gateway-token" \
  "${secret_dir}/catalog-media-gateway-copy-token" \
  "${secret_dir}/media-retention-database-password" \
  "${config_dir}/applications.json"
chown 10002:10002 "${secret_dir}/media-gateway-service-token" \
  "${secret_dir}/media-gateway-retention-service-token" \
  "${secret_dir}/media-gateway-mergin-import-token" \
  "${secret_dir}/media-gateway-mergin-protected-promotion-token" \
  "${secret_dir}/media-gateway-drawpile-export-write-token" \
  "${secret_dir}/media-gateway-catalog-source-read-token" \
  "${secret_dir}/media-gateway-catalog-copy-token" \
  "${secret_dir}/media-gateway-capability-hmac-key"
chown 10003:10003 "${secret_dir}/media-retention-database-url" \
  "${secret_dir}/media-retention-gateway-token"

sed \
  -e "s|^COMPOSE_PROJECT_NAME=.*|COMPOSE_PROJECT_NAME=${project_name}|" \
  -e "s|^TOPOMARE_POSTGRES_IMAGE=.*|TOPOMARE_POSTGRES_IMAGE=${postgres_image}|" \
  -e "s|^TOPOMARE_OPERATOR_IMAGE=.*|TOPOMARE_OPERATOR_IMAGE=${operator_image}|" \
  -e "s|^TOPOMARE_POSTGRES_DATA_DIR=.*|TOPOMARE_POSTGRES_DATA_DIR=${test_dir}/missing-postgres|" \
  -e "s|^TOPOMARE_MEDIA_GATEWAY_DATA_DIR=.*|TOPOMARE_MEDIA_GATEWAY_DATA_DIR=${media_data_dir}|" \
  -e 's/^TOPOMARE_MEDIA_GATEWAY_EXPECTED_PIXEL_DECODER_SHA256=.*/TOPOMARE_MEDIA_GATEWAY_EXPECTED_PIXEL_DECODER_SHA256=b1c72c2f72606d92974f2b560e840efdd9dc3080d3b44c92836bb2b00b0b9264/' \
  -e "s|^TOPOMARE_POSTGRES_INITIALIZE_SENTINEL_FILE=.*|TOPOMARE_POSTGRES_INITIALIZE_SENTINEL_FILE=${sentinel}|" \
  -e "s|/etc/topomare/secrets|${secret_dir}|g" \
  -e "s|/etc/topomare/generated/topomare-realm.json|${generated_dir}/topomare-realm.json|" \
  -e "s|/etc/topomare/config/applications.v1.json|${config_dir}/applications.json|" \
  "${runtime_dir}/.env.example" >"${fixture_env}"
chmod 0600 "${fixture_env}"

# A bind declared with create_host_path:false must fail closed and must not
# silently manufacture the configured production data directory.
if docker compose --env-file "${fixture_env}" --file "${runtime_dir}/compose.yaml" \
  run --rm --no-deps database >/dev/null 2>"${test_dir}/expected-failure.log"; then
  printf 'database unexpectedly started with an absent bind source\n' >&2
  exit 1
fi
[[ ! -e "${test_dir}/missing-postgres" ]] || {
  printf 'Compose created an absent PGDATA bind source\n' >&2
  exit 1
}

mkdir -m 0700 -- "${data_dir}" "${media_data_dir}"
chown 999:999 "${data_dir}"
chown 10002:10002 "${media_data_dir}"
sed -i "s|^TOPOMARE_POSTGRES_DATA_DIR=.*|TOPOMARE_POSTGRES_DATA_DIR=${data_dir}|" "${fixture_env}"

TOPOMARE_RUNTIME_TEST_DISPOSABLE=1 TOPOMARE_PLATFORM_ENV_FILE="${fixture_env}" \
  "${runtime_dir}/scripts/prepare-selinux-contexts.sh" >/dev/null

# The ordinary service must exit with its explicit refusal code on empty
# PGDATA; initialization is authorized only through the separate profile.
require_status 70 runtime_compose run --rm --no-deps database
[[ -z "$(find "${data_dir}" -mindepth 1 -maxdepth 1 -print -quit)" ]] || {
  printf 'normal database startup modified empty PGDATA\n' >&2
  exit 1
}

printf '%s\n' TOPOMARE_POSTGRES_INITIALIZE_V1 >"${sentinel}"
chmod 0600 "${sentinel}"
chown 999:999 "${sentinel}"
TOPOMARE_RUNTIME_TEST_DISPOSABLE=1 TOPOMARE_PLATFORM_ENV_FILE="${fixture_env}" \
  "${runtime_dir}/scripts/initialize-postgres.sh" >/dev/null

[[ -s "${data_dir}/PG_VERSION" ]] || {
  printf 'initializer did not create PG_VERSION\n' >&2
  exit 1
}
[[ ! -e "${sentinel}" ]] || {
  printf 'initializer did not retire its one-use sentinel\n' >&2
  exit 1
}
[[ -z "$(docker compose --env-file "${fixture_env}" --file "${runtime_dir}/compose.yaml" \
  --profile initialize ps --all --quiet database-initialize)" ]] || {
  printf 'initializer container was retained after successful initialization\n' >&2
  exit 1
}
if TOPOMARE_RUNTIME_TEST_DISPOSABLE=1 TOPOMARE_PLATFORM_ENV_FILE="${fixture_env}" \
  "${runtime_dir}/scripts/initialize-postgres.sh" >/dev/null 2>"${test_dir}/expected-failure.log"; then
  printf 'initializer was reusable without a fresh authorization sentinel\n' >&2
  exit 1
fi

if command -v getenforce >/dev/null 2>&1 && [[ "$(getenforce)" == Enforcing ]] \
  && docker info --format '{{json .SecurityOptions}}' | grep -q 'name=selinux'; then
  [[ "$(stat -c '%C' -- "${data_dir}")" == *container_file_t* ]] || {
    printf 'explicit SELinux bind context was not applied to PGDATA: %s\n' \
      "$(stat -c '%C' -- "${data_dir}")" >&2
    exit 1
  }
fi
[[ "$(stat -c '%u:%g:%a' -- "${data_dir}")" == '999:999:700' ]] || {
  printf 'PGDATA ownership or mode drifted during initialization\n' >&2
  exit 1
}

runtime_compose up --detach database >/dev/null
wait_for_database

runtime_compose --profile operator run --rm provision-service-database-roles >/dev/null
runtime_compose --profile operator run --rm migrate >/dev/null
runtime_compose --profile operator run --rm provision-runtime-access >/dev/null
runtime_compose --profile operator run --rm provision-media-retention-access >/dev/null
# The production one-shot is deliberately convergent and safe to rerun with
# the same mounted credential after an interrupted deployment.
runtime_compose --profile operator run --rm provision-media-retention-access >/dev/null

actual="$(docker compose --env-file "${fixture_env}" --file "${runtime_dir}/compose.yaml" \
  exec --no-TTY --env "PGPASSWORD=${runtime_password}" database \
  psql --username topomare_runtime --dbname topomare --tuples-only --no-align \
  --set ON_ERROR_STOP=1 --command \
  "SELECT current_user, to_regclass('iam.users') IS NOT NULL, to_regclass('catalog.publication_proposals') IS NOT NULL, NOT has_table_privilege(current_user, 'catalog.publication_proposals', 'INSERT'), has_function_privilege(current_user, 'catalog.submit_sealed_rockdev_proposal(uuid,text)', 'EXECUTE') AND NOT has_table_privilege(current_user, 'rockdev.mergin_provisioning_runs', 'SELECT') AND NOT has_table_privilege(current_user, 'rockdev.mergin_provisioning_operations', 'SELECT') AND NOT has_table_privilege(current_user, 'catalog.media_reconciliation_runs', 'SELECT') AND NOT has_table_privilege(current_user, 'catalog.media_quarantine_events', 'SELECT');")"
[[ "${actual}" == 'topomare_runtime|t|t|t|t' ]] || {
  printf 'migrated runtime-access contract is unavailable: %s\n' "${actual}" >&2
  exit 1
}

actual="$(docker compose --env-file "${fixture_env}" --file "${runtime_dir}/compose.yaml" \
  exec --no-TTY --env "PGPASSWORD=${catalog_password}" database \
  psql --username topomare_catalog_publisher --dbname topomare --tuples-only --no-align \
  --set ON_ERROR_STOP=1 --command \
  "SELECT current_user, has_table_privilege(current_user, 'catalog.publication_proposals', 'INSERT'), NOT has_table_privilege(current_user, 'rockdev.development_sites', 'UPDATE'), NOT has_function_privilege(current_user, 'catalog.submit_sealed_rockdev_proposal(uuid,text)', 'EXECUTE') AND NOT has_function_privilege(current_user, 'iam.has_effective_global_permission(uuid,text,text)', 'EXECUTE') AND NOT has_table_privilege(current_user, 'rockdev.mergin_provisioning_runs', 'SELECT') AND NOT has_table_privilege(current_user, 'rockdev.mergin_provisioning_operations', 'SELECT') AND NOT has_table_privilege(current_user, 'catalog.media_reconciliation_runs', 'SELECT') AND NOT has_table_privilege(current_user, 'catalog.media_quarantine_events', 'SELECT');")"
[[ "${actual}" == 'topomare_catalog_publisher|t|t|t' ]] || {
  printf 'migrated Catalog publication contract is unavailable: %s\n' "${actual}" >&2
  exit 1
}

actual="$(docker compose --env-file "${fixture_env}" --file "${runtime_dir}/compose.yaml" \
  exec --no-TTY --env "PGPASSWORD=${mergin_password}" database \
  psql --username topomare_mergin_worker --dbname topomare --tuples-only --no-align \
  --set ON_ERROR_STOP=1 --command \
  "SELECT current_user, has_table_privilege(current_user, 'rockdev.mergin_poll_attempts', 'INSERT'), NOT has_table_privilege(current_user, 'rockdev.mergin_poll_attempts', 'UPDATE'), has_column_privilege(current_user, 'rockdev.mergin_poll_attempts', 'finalized_at', 'UPDATE'), NOT has_column_privilege(current_user, 'rockdev.mergin_poll_attempts', 'worker_instance_id', 'UPDATE'), NOT has_schema_privilege(current_user, 'catalog', 'USAGE'), has_function_privilege(current_user, 'iam.has_effective_global_permission(uuid,text,text)', 'EXECUTE'), NOT has_function_privilege(current_user, (SELECT procedure.oid FROM pg_catalog.pg_proc AS procedure JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = procedure.pronamespace WHERE namespace.nspname = 'catalog' AND procedure.proname = 'submit_sealed_rockdev_proposal'), 'EXECUTE') AND NOT has_function_privilege(current_user, 'rockdev.apply_mergin_account_projection(uuid,text,bigint,text,uuid,bigint)', 'EXECUTE') AND NOT has_function_privilege(current_user, 'rockdev.apply_mergin_project_membership(text,uuid,bigint,text,uuid,bigint)', 'EXECUTE') AND NOT has_table_privilege(current_user, 'rockdev.mergin_provisioning_runs', 'SELECT') AND NOT has_table_privilege(current_user, 'rockdev.mergin_provisioning_operations', 'SELECT') AND NOT has_table_privilege(current_user, 'catalog.media_reconciliation_runs', 'SELECT') AND NOT has_table_privilege(current_user, 'catalog.media_quarantine_events', 'SELECT');")"
[[ "${actual}" == 'topomare_mergin_worker|t|t|t|t|t|t|t' ]] || {
  printf 'migrated Mergin worker contract is unavailable: %s\n' "${actual}" >&2
  exit 1
}

actual="$(docker compose --env-file "${fixture_env}" --file "${runtime_dir}/compose.yaml" \
  exec --no-TTY --env "PGPASSWORD=${retention_password}" database \
  psql --username topomare_media_retention_worker --dbname topomare \
  --tuples-only --no-align --set ON_ERROR_STOP=1 --command \
  'SELECT current_user, rockdev.assert_media_retention_worker_access();')"
[[ "${actual}" == 'topomare_media_retention_worker|t' ]] || {
  printf 'migrated media retention worker contract is unavailable: %s\n' "${actual}" >&2
  exit 1
}

runtime_compose restart database >/dev/null
wait_for_database

printf 'platform runtime first-install/startup test passed (UID 999 PGDATA, UID 10001 operator, SELinux bind labels)\n'
