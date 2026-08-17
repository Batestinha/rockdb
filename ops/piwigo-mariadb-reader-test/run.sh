#!/usr/bin/env bash
set -euo pipefail

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
test_dir="$root_dir/ops/piwigo-mariadb-reader-test"
compose_file="$test_dir/compose.yaml"
project_name="topomare-piwigo-reader-test-$$"
default_image="mariadb@sha256:78a5047d3ba33975f183f183c2464cc7f1eab13ec8667e57cc9a5821d6da7577"
export TOPOMARE_PIWIGO_MARIADB_TEST_IMAGE="${TOPOMARE_PIWIGO_MARIADB_TEST_IMAGE:-$default_image}"
fixture_tmp_dir="$(mktemp -d /tmp/topomare-piwigo-reader-test.XXXXXX)"
export TOPOMARE_PIWIGO_MARIADB_TEST_FIXTURE="$fixture_tmp_dir/001-piwigo-source.sql"
cp -- "$test_dir/fixtures/001-piwigo-source.sql" "$TOPOMARE_PIWIGO_MARIADB_TEST_FIXTURE"

cleanup() {
  exit_status=$?
  if [[ "$exit_status" -ne 0 ]] && \
    docker container inspect "${project_name}-piwigo-mariadb-test-1" >/dev/null 2>&1; then
    docker logs "${project_name}-piwigo-mariadb-test-1" >&2 || true
  fi
  docker compose --project-directory "$test_dir" --project-name "$project_name" \
    -f "$compose_file" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -f -- "$TOPOMARE_PIWIGO_MARIADB_TEST_FIXTURE"
  rmdir -- "$fixture_tmp_dir"
  exit "$exit_status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ ! "$TOPOMARE_PIWIGO_MARIADB_TEST_IMAGE" =~ ^[^[:space:]@]+@sha256:[a-f0-9]{64}$ ]]; then
  echo "TOPOMARE_PIWIGO_MARIADB_TEST_IMAGE must be an immutable sha256 digest reference" >&2
  exit 1
fi

docker image inspect "$TOPOMARE_PIWIGO_MARIADB_TEST_IMAGE" >/dev/null
"$root_dir/node_modules/.bin/tsc" -p "$test_dir/tsconfig.json"

docker compose --project-directory "$test_dir" --project-name "$project_name" \
  -f "$compose_file" up --detach --wait

published_address="$(docker compose --project-directory "$test_dir" \
  --project-name "$project_name" -f "$compose_file" \
  port piwigo-mariadb-test 3306)"
published_port="${published_address##*:}"
if [[ ! "$published_port" =~ ^[0-9]+$ ]]; then
  echo "could not determine disposable MariaDB port" >&2
  exit 1
fi

TOPOMARE_PIWIGO_MARIADB_TEST_ROOT_URL="mariadb://root:local-test-only-root@127.0.0.1:${published_port}/piwigo_clone" \
  "$root_dir/node_modules/.bin/tsx" "$test_dir/exercise.ts"
