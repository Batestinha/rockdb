#!/usr/bin/env bash
set -euo pipefail

project_name="${ROCKDB_TEST_COMPOSE_PROJECT:-rockdb-integration}"
database_port="${ROCKDB_TEST_DATABASE_PORT:-55432}"
database_url="postgresql://rockdb_test:local-test-only@127.0.0.1:${database_port}/rockdb_test"
postgres_image="${ROCKDB_DEV_POSTGRES_IMAGE:-postgis/postgis:16-3.4}"

cleanup() {
  ROCKDB_DEV_POSTGRES_IMAGE="$postgres_image" \
    ROCKDB_TEST_DATABASE_PORT="$database_port" \
    docker compose --project-name "$project_name" -f compose.test.yaml \
      down --remove-orphans >/dev/null 2>&1 || true
}

finish() {
  status=$?
  if (( status != 0 )); then
    ROCKDB_DEV_POSTGRES_IMAGE="$postgres_image" \
      ROCKDB_TEST_DATABASE_PORT="$database_port" \
      docker compose --project-name "$project_name" -f compose.test.yaml \
        logs database-test || true
  fi
  cleanup
  exit "$status"
}
trap finish EXIT

cleanup
ROCKDB_DEV_POSTGRES_IMAGE="$postgres_image" \
  ROCKDB_TEST_DATABASE_PORT="$database_port" \
  docker compose --project-name "$project_name" -f compose.test.yaml up -d --wait

ROCKDB_MIGRATOR_DATABASE_URL="$database_url" npm run db:migrate
ROCKDB_MIGRATOR_DATABASE_URL="$database_url" npm run db:verify

for fixture in db/tests/*.sql; do
  docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
    psql --username rockdb_test --dbname rockdb_test --no-psqlrc \
    < "$fixture"
done

ROCKDB_TEST_DATABASE_URL="$database_url" npm run test:integration
