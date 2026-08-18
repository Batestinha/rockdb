#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
repository_root="$(cd -- "${runtime_dir}/../.." && pwd)"
test_dir="$(mktemp -d /tmp/topomare-drawpile-worker-role.XXXXXX)"
test_name="topomare-drawpile-role-${test_dir##*.}"
image="${TOPOMARE_DRAWPILE_ROLE_TEST_IMAGE:-postgis/postgis:16-3.4}"
worker_session_pid=''

cleanup() {
  if [[ -n "${worker_session_pid}" ]]; then
    kill "${worker_session_pid}" >/dev/null 2>&1 || true
    wait "${worker_session_pid}" >/dev/null 2>&1 || true
  fi
  docker stop --time 5 "${test_name}" >/dev/null 2>&1 || true
  docker rm "${test_name}" >/dev/null 2>&1 || true
  find "${test_dir}" -depth -delete
}
trap cleanup EXIT

owner_password='role-test-owner-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
runtime_password='role-test-runtime-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
catalog_password='role-test-catalog-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
mergin_password='role-test-mergin-yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy'
keycloak_password='role-test-keycloak-xxxxxxxxxxxxxxxxxxxxxxxxxxxx'
worker_password_1='role-test-worker-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
worker_password_2='role-test-worker-yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy'
printf '%s\n' "${owner_password}" >"${test_dir}/owner"
printf '%s\n' "${runtime_password}" >"${test_dir}/runtime"
printf '%s\n' "${catalog_password}" >"${test_dir}/catalog"
printf '%s\n' "${mergin_password}" >"${test_dir}/mergin"
printf '%s\n' "${keycloak_password}" >"${test_dir}/keycloak"
printf '%s\n' "${worker_password_1}" >"${test_dir}/worker-password"
cp -- "${repository_root}/ops/platform-runtime/postgres-init.sh" "${test_dir}/postgres-init.sh"
chmod 0644 "${test_dir}/owner" "${test_dir}/runtime" "${test_dir}/catalog" \
  "${test_dir}/mergin" "${test_dir}/keycloak" \
  "${test_dir}/postgres-init.sh"
chmod 0600 "${test_dir}/worker-password"

docker run --detach --name "${test_name}" \
  --tmpfs /var/lib/postgresql/data:rw,noexec,nosuid,nodev \
  --publish 127.0.0.1::5432 \
  --env POSTGRES_DB=topomare \
  --env POSTGRES_USER=topomare_owner \
  --env POSTGRES_PASSWORD_FILE=/run/secrets/owner \
  --env TOPOMARE_RUNTIME_DATABASE_PASSWORD_FILE=/run/secrets/runtime \
  --env TOPOMARE_CATALOG_DATABASE_PASSWORD_FILE=/run/secrets/catalog \
  --env TOPOMARE_MERGIN_WORKER_DATABASE_PASSWORD_FILE=/run/secrets/mergin \
  --env TOPOMARE_KEYCLOAK_DATABASE_PASSWORD_FILE=/run/secrets/keycloak \
  --volume "${test_dir}/owner:/run/secrets/owner:ro,z" \
  --volume "${test_dir}/runtime:/run/secrets/runtime:ro,z" \
  --volume "${test_dir}/catalog:/run/secrets/catalog:ro,z" \
  --volume "${test_dir}/mergin:/run/secrets/mergin:ro,z" \
  --volume "${test_dir}/keycloak:/run/secrets/keycloak:ro,z" \
  --volume "${test_dir}/postgres-init.sh:/docker-entrypoint-initdb.d/010-topomare-roles.sh:ro,z" \
  "${image}" >/dev/null

for attempt in {1..60}; do
  if docker exec "${test_name}" pg_isready -h 127.0.0.1 -U topomare_owner -d topomare \
    >/dev/null 2>&1; then
    break
  fi
  if [[ "${attempt}" == 60 ]]; then
    docker logs "${test_name}" >&2
    exit 1
  fi
  sleep 1
done
port="$(docker port "${test_name}" 5432/tcp)"
port="${port##*:}"
(
  cd -- "${repository_root}"
  TOPOMARE_DATABASE_URL="postgresql://topomare_owner:${owner_password}@127.0.0.1:${port}/topomare" \
    npm run db:migrate >/dev/null
)
docker exec -i "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  <"${repository_root}/ops/platform-runtime/provision-runtime-access.sql" >/dev/null

# Exercise the exact stdin-COPY/server-side-DO credential path while COPY is
# active. PostgreSQL activity and statement logging must expose only fixed SQL,
# never either credential value or COPY data.
activity_password='role-test-activity-zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'
docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c "ALTER DATABASE topomare SET log_statement = 'all'" >/dev/null
(
  {
    printf '%s\n' \
      '\set ON_ERROR_STOP on' \
      'CREATE TEMP TABLE pg_temp.drawpile_worker_password_input (value text NOT NULL);' \
      '\copy pg_temp.drawpile_worker_password_input (value) FROM STDIN' \
      "${activity_password}"
    sleep 2
    printf '%s\n' '\.'
    sed -n '1,$p' "${runtime_dir}/provision-database-access.sql"
  } | docker exec -i "${test_name}" psql -U topomare_owner -d topomare --no-psqlrc \
    --file=- >/dev/null
) &
activity_provision_pid=$!
activity_capture="${test_dir}/pg-stat-activity"
for attempt in {1..30}; do
  docker exec "${test_name}" psql -U topomare_owner -d topomare -Atc \
    "SELECT query FROM pg_catalog.pg_stat_activity WHERE datname = 'topomare' AND pid <> pg_backend_pid()" \
    >"${activity_capture}"
  grep -Fq 'drawpile_worker_password_input' "${activity_capture}" && break
  sleep 0.05
done
wait "${activity_provision_pid}"
grep -Fq 'drawpile_worker_password_input' "${activity_capture}" || {
  echo 'Drawpile credential COPY was not observable as fixed server activity' >&2
  exit 1
}
if grep -Fq "${activity_password}" "${activity_capture}"; then
  echo 'Drawpile credential COPY data appeared in pg_stat_activity' >&2
  exit 1
fi
docker logs "${test_name}" >"${test_dir}/postgres.log" 2>&1
for secret in "${owner_password}" "${activity_password}"; do
  if grep -Fq "${secret}" "${test_dir}/postgres.log"; then
    echo 'Drawpile database credential appeared in PostgreSQL statement logs' >&2
    exit 1
  fi
done

printf 'postgresql://topomare_owner:%s@127.0.0.1:%s/topomare\n' \
  "${owner_password}" "${port}" >"${test_dir}/admin-url"
chmod 0600 "${test_dir}/admin-url"
TOPOMARE_DRAWPILE_WORKER_ADMIN_DATABASE_URL_FILE="${test_dir}/admin-url" \
TOPOMARE_DRAWPILE_WORKER_DATABASE_PASSWORD_FILE="${test_dir}/worker-password" \
  "${runtime_dir}/scripts/provision-database-access.sh" >/dev/null
docker logs "${test_name}" >"${test_dir}/postgres.log" 2>&1
for secret in "${owner_password}" "${activity_password}" "${worker_password_1}"; do
  if grep -Fq "${secret}" "${test_dir}/postgres.log"; then
    echo 'Drawpile database credential appeared in PostgreSQL statement logs' >&2
    exit 1
  fi
done

write_worker_connection() {
  local password="$1"
  printf '%s\n' \
    '[worker]' \
    'host=127.0.0.1' \
    "port=${port}" \
    'dbname=topomare' \
    'user=topomare_drawpile_worker' \
    >"${test_dir}/worker-service"
  printf '127.0.0.1:%s:topomare:topomare_drawpile_worker:%s\n' \
    "${port}" "${password}" >"${test_dir}/worker-pgpass"
  chmod 0600 "${test_dir}/worker-service" "${test_dir}/worker-pgpass"
}
worker_can_connect() {
  PGSERVICEFILE="${test_dir}/worker-service" PGPASSFILE="${test_dir}/worker-pgpass" \
    PGSERVICE=worker psql --no-psqlrc -Atc 'SELECT current_user' 2>/dev/null
}
start_worker_session() {
  PGSERVICEFILE="${test_dir}/worker-service" PGPASSFILE="${test_dir}/worker-pgpass" \
    PGSERVICE=worker psql --no-psqlrc -c 'SELECT pg_sleep(120)' \
    >"${test_dir}/worker-session.log" 2>&1 &
  worker_session_pid=$!
  for attempt in {1..50}; do
    if [[ "$(docker exec "${test_name}" psql -U topomare_owner -d topomare -Atc \
      "SELECT count(*) FROM pg_catalog.pg_stat_activity WHERE usename = 'topomare_drawpile_worker'")" == 1 ]]; then
      return 0
    fi
    sleep 0.1
  done
  echo 'long-lived Drawpile worker test session did not connect' >&2
  return 1
}
require_worker_session_terminated() {
  local action="$1"
  if wait "${worker_session_pid}"; then
    printf '%s left an existing Drawpile worker database session alive\n' "${action}" >&2
    exit 1
  fi
  worker_session_pid=''
}

write_worker_connection "${worker_password_1}"
[[ "$(worker_can_connect)" == topomare_drawpile_worker ]]
printf 'postgresql://topomare_drawpile_worker:%s@127.0.0.1:%s/topomare\n' \
  "${worker_password_1}" "${port}" >"${test_dir}/worker-url"
chmod 0600 "${test_dir}/worker-url"
assert_worker_contract() {
  (
    cd -- "${repository_root}"
    TOPOMARE_DRAWPILE_ROLE_TEST_URL_FILE="${test_dir}/worker-url" \
      node --import tsx --input-type=module <<'NODE'
import { readFile } from "node:fs/promises";
import { createDatabasePool } from "./services/api/src/database.ts";
import { assertDrawpileWorkerDatabaseContract } from "./services/api/src/rockdev/drawpile-worker-database-contract.ts";
const url = (await readFile(process.env.TOPOMARE_DRAWPILE_ROLE_TEST_URL_FILE, "utf8")).trim();
const pool = createDatabasePool(url);
try { await assertDrawpileWorkerDatabaseContract(pool); } finally { await pool.end(); }
NODE
  )
}
expect_worker_contract_failure() {
  if assert_worker_contract >/dev/null 2>&1; then
    printf 'startup database contract accepted privilege drift: %s\n' "$1" >&2
    exit 1
  fi
}

assert_worker_contract
docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'GRANT topomare_drawpile_worker TO topomare_runtime' >/dev/null
expect_worker_contract_failure 'worker role granted to another principal'
docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'REVOKE topomare_drawpile_worker FROM topomare_runtime' >/dev/null

docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'GRANT CREATE,TEMP ON DATABASE topomare TO topomare_drawpile_worker' >/dev/null
expect_worker_contract_failure 'database CREATE/TEMP'
docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'REVOKE CREATE,TEMP ON DATABASE topomare FROM topomare_drawpile_worker' >/dev/null

docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'CREATE DATABASE topomare_drawpile_worker_owned_drift OWNER topomare_drawpile_worker' >/dev/null
expect_worker_contract_failure 'database ownership'
docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'DROP DATABASE topomare_drawpile_worker_owned_drift' >/dev/null

docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'GRANT USAGE ON SEQUENCE rockdev.topo_line_code_sequence TO topomare_drawpile_worker' >/dev/null
expect_worker_contract_failure 'sequence USAGE'
docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'REVOKE ALL ON SEQUENCE rockdev.topo_line_code_sequence FROM topomare_drawpile_worker' >/dev/null

docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'GRANT SELECT (id) ON rockdev.outbox TO topomare_drawpile_worker' >/dev/null
expect_worker_contract_failure 'unexpected column SELECT'
docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'REVOKE SELECT (id) ON rockdev.outbox FROM topomare_drawpile_worker' >/dev/null

docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'CREATE SCHEMA drawpile_worker_owned_drift AUTHORIZATION topomare_drawpile_worker' >/dev/null
expect_worker_contract_failure 'schema ownership'
docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'DROP SCHEMA drawpile_worker_owned_drift' >/dev/null

docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'CREATE TABLE public.drawpile_worker_owned_drift (id integer); ALTER TABLE public.drawpile_worker_owned_drift OWNER TO topomare_drawpile_worker' >/dev/null
expect_worker_contract_failure 'relation ownership'
docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'DROP TABLE public.drawpile_worker_owned_drift' >/dev/null

docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c "CREATE FUNCTION public.drawpile_worker_owned_drift() RETURNS integer LANGUAGE sql IMMUTABLE AS 'SELECT 1'; ALTER FUNCTION public.drawpile_worker_owned_drift() OWNER TO topomare_drawpile_worker" >/dev/null
expect_worker_contract_failure 'function ownership'
docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'DROP FUNCTION public.drawpile_worker_owned_drift()' >/dev/null
assert_worker_contract

expect_runtime_failure() {
  local expected="$1"
  local sql="$2"
  local output
  if output="$(docker exec -i "${test_name}" psql -U topomare_runtime -d topomare \
    --set=ON_ERROR_STOP=1 2>&1 <<<"${sql}")"; then
    printf 'runtime unexpectedly crossed Drawpile boundary: %s\n' "${expected}" >&2
    exit 1
  fi
  grep -Fq "${expected}" <<<"${output}" || {
    printf 'runtime rejection did not come from expected guard: %s\n' "${output}" >&2
    exit 1
  }
}

expect_runtime_failure 'permission denied for function claim_next_drawpile_command' \
  "SELECT * FROM rockdev.claim_next_drawpile_command('forbidden',30,1,1,1);"
expect_runtime_failure 'drawing documents must enter through pending provisioning' "
  INSERT INTO rockdev.drawing_documents (
    id, photo_id, session_alias, background_pixel_sha256,
    background_blob_id, provisioning_idempotency_key,
    bootstrap_contract, bootstrap_contract_sha256,
    expected_admin_description, expected_admin_description_sha256,
    started_by, state, drawpile_session_ulid,
    drawpile_photo_layer_id, provisioned_at
  ) VALUES (
    '31000000-0000-4000-8000-000000000001',
    '31000000-0000-4000-8000-000000000002',
    'topo-0000000000000000001', repeat('1',64),
    '31000000-0000-4000-8000-000000000003',
    'drawpile-provision:31000000-0000-4000-8000-000000000001',
    '{}'::jsonb, repeat('2',64), 'forged', repeat('3',64),
    '31000000-0000-4000-8000-000000000004',
    'ACTIVE', '01j5a7b8c9d0e1f2g3h4jkmnpq', 1, clock_timestamp()
  );"
expect_runtime_failure 'Drawpile route layer IDs cannot be supplied on insert' "
  INSERT INTO rockdev.topo_lines (
    drawing_document_id, stable_code, semantic_layer_id,
    label, problem_name, created_by,
    mutation_id, request_sha256, drawpile_layer_id
  ) VALUES (
    '31000000-0000-4000-8000-000000000001', 'R999999',
    '31000000-0000-4000-8000-000000000006', 'forged', 'forged',
    '31000000-0000-4000-8000-000000000004',
    '31000000-0000-4000-8000-000000000005', repeat('4',64), 99
  );"
expect_runtime_failure 'unsupported Drawpile outbox topic' "
  INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
  VALUES ('drawpile.legacy_fallback', '31000000-0000-4000-8000-000000000001', '{}'::jsonb);"
expect_runtime_failure 'Drawpile provision outbox payload does not match its document' "
  INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
  VALUES (
    'drawpile.document.provision',
    '31000000-0000-4000-8000-000000000001',
    jsonb_build_object(
      'drawingDocumentId', '31000000-0000-4000-8000-000000000001',
      'idempotencyKey', 'drawpile-provision:31000000-0000-4000-8000-000000000001'
    )
  );"

if PGSERVICEFILE="${test_dir}/worker-service" PGPASSFILE="${test_dir}/worker-pgpass" \
  PGSERVICE=worker psql --no-psqlrc -c \
  "INSERT INTO rockdev.outbox (topic, aggregate_id, payload) VALUES ('x','31000000-0000-4000-8000-000000000001','{}')" \
  >/dev/null 2>&1; then
  echo 'dedicated Drawpile worker role gained direct outbox DML' >&2
  exit 1
fi

# Seed stale grants, then prove provisioning converges back to the allowlist
# while rotating only this credential.
docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'GRANT INSERT ON rockdev.outbox TO topomare_drawpile_worker' \
  -c 'GRANT EXECUTE ON FUNCTION rockdev.start_topo(uuid,uuid,text) TO topomare_drawpile_worker' \
  >/dev/null
start_worker_session
printf '%s\n' "${worker_password_2}" >"${test_dir}/worker-password"
TOPOMARE_DRAWPILE_WORKER_ADMIN_DATABASE_URL_FILE="${test_dir}/admin-url" \
TOPOMARE_DRAWPILE_WORKER_DATABASE_PASSWORD_FILE="${test_dir}/worker-password" \
  "${runtime_dir}/scripts/provision-database-access.sh" >/dev/null
require_worker_session_terminated 'credential rotation'
if worker_can_connect >/dev/null 2>&1; then
  echo 'old Drawpile worker database credential survived rotation' >&2
  exit 1
fi
write_worker_connection "${worker_password_2}"
[[ "$(worker_can_connect)" == topomare_drawpile_worker ]]

start_worker_session
TOPOMARE_DRAWPILE_WORKER_ADMIN_DATABASE_URL_FILE="${test_dir}/admin-url" \
  "${runtime_dir}/scripts/revoke-database-access.sh" >/dev/null
require_worker_session_terminated 'credential revocation'
if worker_can_connect >/dev/null 2>&1; then
  echo 'revoked Drawpile worker database credential still connects' >&2
  exit 1
fi
[[ "$(docker exec "${test_name}" psql -U topomare_runtime -d topomare -Atc 'SELECT current_user')" == topomare_runtime ]]

printf 'Drawpile worker database-role rotation, revocation, and integrity contract passed\n'
