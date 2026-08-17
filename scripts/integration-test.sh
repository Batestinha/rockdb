#!/usr/bin/env bash
set -euo pipefail

project_name="topomare-platform-integration"
database_port="${TOPOMARE_TEST_DATABASE_PORT:-55432}"
database_url="postgresql://topomare_test:local-test-only@127.0.0.1:${database_port}/topomare_test"
identity_database_name="topomare_identity_migration_test"
identity_database_url="postgresql://topomare_test:local-test-only@127.0.0.1:${database_port}/${identity_database_name}"
postgres_image="${TOPOMARE_POSTGRES_IMAGE:-postgis/postgis:16-3.4}"

cleanup() {
  TOPOMARE_POSTGRES_IMAGE="$postgres_image" \
    TOPOMARE_TEST_DATABASE_PORT="$database_port" \
    docker compose --project-name "$project_name" -f compose.test.yaml down --remove-orphans >/dev/null 2>&1 || true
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
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username topomare_test --dbname topomare_test --no-psqlrc \
  < db/tests/007_rockdev_workflow.sql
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
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username topomare_test --dbname topomare_test --no-psqlrc \
  < db/tests/014_mergin_native_geopackage_provenance.sql
TOPOMARE_DATABASE_URL="$database_url" npm run drawpile:provision-identities -- --dry-run
TOPOMARE_DATABASE_URL="$database_url" npm run drawpile:provision-identities -- --check
TOPOMARE_TEST_DATABASE_URL="$database_url" npm run test:integration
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
