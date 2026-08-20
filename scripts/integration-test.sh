#!/usr/bin/env bash
set -euo pipefail

project_name="${TOPOMARE_TEST_COMPOSE_PROJECT:-topomare-platform-integration}"
database_port="${TOPOMARE_TEST_DATABASE_PORT:-55432}"
database_url="postgresql://topomare_test:local-test-only@127.0.0.1:${database_port}/topomare_test"
identity_database_name="topomare_identity_migration_test"
identity_database_url="postgresql://topomare_test:local-test-only@127.0.0.1:${database_port}/${identity_database_name}"
identity_role_database_name="topomare_identity_role_contract_test"
identity_role_admin_database_url="postgresql://topomare_test:local-test-only@127.0.0.1:${database_port}/${identity_role_database_name}"
identity_importer_role="topomare_identity_importer_contract_test"
identity_runtime_role="topomare_runtime_contract_test"
identity_importer_database_url="postgresql://${identity_importer_role}:local-test-only-identity-importer@127.0.0.1:${database_port}/${identity_role_database_name}"
identity_runtime_database_url="postgresql://${identity_runtime_role}:local-test-only-runtime@127.0.0.1:${database_port}/${identity_role_database_name}"
postgres_image="${TOPOMARE_POSTGRES_IMAGE:-postgis/postgis:16-3.4}"
drawpile_role_test_image="${TOPOMARE_DRAWPILE_ROLE_TEST_IMAGE:-${postgres_image}}"
media_retention_role_test_image="${TOPOMARE_MEDIA_RETENTION_ROLE_TEST_IMAGE:-${postgres_image}}"
mergin_attachment_role_test_image="${TOPOMARE_MERGIN_ATTACHMENT_ROLE_TEST_IMAGE:-${postgres_image}}"

cleanup() {
  TOPOMARE_POSTGRES_IMAGE="$postgres_image" \
    TOPOMARE_TEST_DATABASE_PORT="$database_port" \
    docker compose --project-name "$project_name" -f compose.test.yaml down --remove-orphans >/dev/null 2>&1 || true
}

run_mergin_sql_test() {
  local test_file="$1"
  {
    cat db/tests/support/mergin-provisioning-ledger-fixture.sql
    cat "$test_file"
  } | docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
    psql --username topomare_test --dbname topomare_test --no-psqlrc
}

finish() {
  status=$?
  if (( status != 0 )); then
    TOPOMARE_POSTGRES_IMAGE="$postgres_image" \
      TOPOMARE_TEST_DATABASE_PORT="$database_port" \
      docker compose --project-name "$project_name" -f compose.test.yaml logs database-test || true
  fi
  cleanup
  exit "$status"
}
trap finish EXIT

cleanup
TOPOMARE_POSTGRES_IMAGE="$postgres_image" \
  TOPOMARE_TEST_DATABASE_PORT="$database_port" \
  docker compose --project-name "$project_name" -f compose.test.yaml up -d --wait

TOPOMARE_DATABASE_URL="$database_url" npm run db:migrate
TOPOMARE_DATABASE_URL="$database_url" npm run db:verify
run_mergin_sql_test db/tests/007_rockdev_workflow.sql
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username topomare_test --dbname topomare_test --no-psqlrc \
  < db/tests/008_catalog_publication_invariants.sql
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username topomare_test --dbname topomare_test --no-psqlrc \
  < db/tests/009_drawpile_authenticated_layer_policy.sql
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username topomare_test --dbname topomare_test --no-psqlrc \
  < db/tests/010_drawpile_identity_aliases.sql
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username topomare_test --dbname topomare_test --no-psqlrc \
  < db/tests/011_mergin_project_identity_baseline.sql
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username topomare_test --dbname topomare_test --no-psqlrc \
  < db/tests/012_drawpile_native_session_identifiers.sql
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username topomare_test --dbname topomare_test --no-psqlrc \
  < db/tests/013_audit_event_immutability.sql
run_mergin_sql_test db/tests/014_mergin_native_geopackage_provenance.sql
run_mergin_sql_test db/tests/017_rockdev_direct_site_workflow.sql
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username topomare_test --dbname topomare_test --no-psqlrc \
  < db/tests/018_rockdev_media_and_topo_lifecycle.sql
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username topomare_test --dbname topomare_test --no-psqlrc \
  < db/tests/019_rockdev_promotion_snapshot_sealing.sql
run_mergin_sql_test db/tests/020_mergin_poller_evidence.sql
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username topomare_test --dbname topomare_test --no-psqlrc \
  < db/tests/021_drawpile_outbox_worker.sql
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username topomare_test --dbname topomare_test --no-psqlrc \
  < db/tests/022_catalog_media_import.sql
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username topomare_test --dbname topomare_test --no-psqlrc \
  < db/tests/023_audited_media_retention.sql
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username topomare_test --dbname topomare_test --no-psqlrc \
  < db/tests/024_catalog_authority_boundary.sql
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username topomare_test --dbname topomare_test --no-psqlrc \
  < db/tests/025_mergin_provisioning_boundary.sql
run_mergin_sql_test db/tests/026_mergin_attachment_import.sql
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username topomare_test --dbname topomare_test --no-psqlrc \
  < db/tests/027_drawpile_png_object_key.sql
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username topomare_test --dbname topomare_test --no-psqlrc \
  < db/tests/028_catalog_media_source_locator.sql
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username topomare_test --dbname topomare_test --no-psqlrc \
  < db/tests/029_catalog_media_reconciliation.sql
npm run catalog-media:test-engine-closure
npm run catalog-media:test-database-access-policy
npm run catalog-media:test-quiescence-policy
TOPOMARE_DATABASE_URL="$database_url" npm run drawpile:provision-identities -- --dry-run
TOPOMARE_DATABASE_URL="$database_url" npm run drawpile:provision-identities -- --check
TOPOMARE_TEST_DATABASE_URL="$database_url" npm run test:integration
TOPOMARE_RETENTION_TEST_DATABASE_URL="$database_url" \
  npm --workspace @topomare/media-retention-worker run test:integration
TOPOMARE_DRAWPILE_AGENT_TEST_DATABASE_URL="$database_url" \
  npm --workspace @topomare/drawpile-command-agent run test:integration
TOPOMARE_DATABASE_URL="$database_url" npm run iam:reconcile-applications -- \
  --registry ops/application-registry/applications.example.json
TOPOMARE_DATABASE_URL="$database_url" npm run iam:reconcile-applications -- \
  --registry ops/application-registry/applications.example.json
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  createdb --username topomare_test --owner topomare_test "$identity_database_name"
TOPOMARE_DATABASE_URL="$identity_database_url" npm run db:migrate
TOPOMARE_DATABASE_URL="$identity_database_url" npm run db:verify
TOPOMARE_MIGRATION_TEST_DATABASE_URL="$identity_database_url" \
  TOPOMARE_MIGRATION_TEST_DISPOSABLE=1 \
  npm --workspace @topomare/migration-tools run test:integration
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  createdb --username topomare_test --owner topomare_test "$identity_role_database_name"
TOPOMARE_DATABASE_URL="$identity_role_admin_database_url" npm run db:migrate
TOPOMARE_DATABASE_URL="$identity_role_admin_database_url" npm run db:verify
TOPOMARE_IDENTITY_CUTOVER_ADMIN_DATABASE_URL="$identity_role_admin_database_url" \
  TOPOMARE_IDENTITY_MIGRATION_DATABASE_ROLE="$identity_importer_role" \
  TOPOMARE_RUNTIME_DATABASE_ROLE="$identity_runtime_role" \
  TOPOMARE_IDENTITY_ROLE_CONTRACT_TEST_DISPOSABLE=1 \
  ./ops/identity-cutover/tests/prepare-disposable-database-roles.sh
TOPOMARE_IDENTITY_CUTOVER_ADMIN_DATABASE_URL="$identity_role_admin_database_url" \
  TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL="$identity_importer_database_url" \
  TOPOMARE_RUNTIME_DATABASE_URL="$identity_runtime_database_url" \
  TOPOMARE_IDENTITY_MIGRATION_DATABASE_ROLE="$identity_importer_role" \
  TOPOMARE_RUNTIME_DATABASE_ROLE="$identity_runtime_role" \
  TOPOMARE_IDENTITY_ROLE_CONTRACT_TEST_DISPOSABLE=1 \
  ./ops/identity-cutover/tests/database-role-contract-test.sh
./ops/piwigo-mariadb-reader-test/run.sh
TOPOMARE_DRAWPILE_ROLE_TEST_IMAGE="${drawpile_role_test_image}" \
  ./ops/drawpile-worker/scripts/tests/database-role-test.sh
TOPOMARE_MEDIA_RETENTION_ROLE_TEST_IMAGE="${media_retention_role_test_image}" \
  ./ops/media-retention-worker/scripts/tests/database-role-test.sh
TOPOMARE_MERGIN_ATTACHMENT_ROLE_TEST_IMAGE="${mergin_attachment_role_test_image}" \
  ./ops/mergin-attachment-worker/scripts/tests/database-role-test.sh
