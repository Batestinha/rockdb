#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
repository_root="$(cd -- "${runtime_dir}/../.." && pwd)"
test_dir="$(mktemp -d /tmp/topomare-media-retention-role.XXXXXX)"
test_name="topomare-media-retention-role-${test_dir##*.}"
image="${TOPOMARE_MEDIA_RETENTION_ROLE_TEST_IMAGE:-postgis/postgis:16-3.4}"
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

owner_password='retention-role-owner-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
runtime_password='retention-role-runtime-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
catalog_password='retention-role-catalog-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
mergin_password='retention-role-mergin-yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy'
keycloak_password='retention-role-keycloak-xxxxxxxxxxxxxxxxxxxxxxxxxxxx'
worker_password_1='retention-role-worker-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
worker_password_2='retention-role-worker-yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy'
activity_password='retention-role-activity-zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'
printf '%s\n' "${owner_password}" >"${test_dir}/owner"
printf '%s\n' "${runtime_password}" >"${test_dir}/runtime"
printf '%s\n' "${catalog_password}" >"${test_dir}/catalog"
printf '%s\n' "${mergin_password}" >"${test_dir}/mergin"
printf '%s\n' "${keycloak_password}" >"${test_dir}/keycloak"
printf '%s\n' "${worker_password_1}" >"${test_dir}/worker-password"
cp -- "${repository_root}/ops/platform-runtime/postgres-init.sh" \
  "${test_dir}/postgres-init.sh"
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
  if docker exec "${test_name}" \
    pg_isready -h 127.0.0.1 -U topomare_owner -d topomare >/dev/null 2>&1; then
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

# Exercise the fixed COPY/DO credential path while COPY is active. Neither
# pg_stat_activity, statement logs, nor process arguments may contain COPY data.
docker exec "${test_name}" psql -U topomare_owner -d topomare \
  --set=ON_ERROR_STOP=1 -c "ALTER DATABASE topomare SET log_statement = 'all'" \
  >/dev/null
(
  {
    printf '%s\n' \
      '\set ON_ERROR_STOP on' \
      'CREATE TEMP TABLE pg_temp.media_retention_worker_password_input (value text NOT NULL);' \
      '\copy pg_temp.media_retention_worker_password_input (value) FROM STDIN' \
      "${activity_password}"
    sleep 2
    printf '%s\n' '\.'
    sed -n '1,$p' "${runtime_dir}/provision-database-access.sql"
  } | docker exec -i "${test_name}" \
    psql -U topomare_owner -d topomare --no-psqlrc --file=- >/dev/null
) &
activity_provision_pid=$!
activity_capture="${test_dir}/pg-stat-activity"
for attempt in {1..40}; do
  docker exec "${test_name}" psql -U topomare_owner -d topomare -Atc \
    "SELECT query FROM pg_catalog.pg_stat_activity WHERE datname = 'topomare' AND pid <> pg_backend_pid()" \
    >"${activity_capture}"
  grep -Fq 'media_retention_worker_password_input' "${activity_capture}" && break
  sleep 0.05
done
if ps eww -p "${activity_provision_pid}" | grep -Fq "${activity_password}"; then
  echo 'media retention credential appeared in process arguments or environment' >&2
  exit 1
fi
wait "${activity_provision_pid}"
grep -Fq 'media_retention_worker_password_input' "${activity_capture}" || {
  echo 'media retention credential COPY was not observable as fixed activity' >&2
  exit 1
}
if grep -Fq "${activity_password}" "${activity_capture}"; then
  echo 'media retention credential COPY data appeared in pg_stat_activity' >&2
  exit 1
fi

printf 'postgresql://topomare_owner:%s@127.0.0.1:%s/topomare\n' \
  "${owner_password}" "${port}" >"${test_dir}/admin-url"
chmod 0600 "${test_dir}/admin-url"
ln -s "${test_dir}/admin-url" "${test_dir}/admin-url-link"
ln -s "${test_dir}/worker-password" "${test_dir}/worker-password-link"
if node "${runtime_dir}/scripts/prepare-psql-session.mjs" service \
  "${test_dir}/admin-url-link" "${test_dir}/forbidden-service" >/dev/null 2>&1; then
  echo 'media retention provisioning accepted a symlinked admin secret' >&2
  exit 1
fi
if node "${runtime_dir}/scripts/prepare-psql-session.mjs" worker-password \
  "${test_dir}/worker-password-link" >/dev/null 2>&1; then
  echo 'media retention provisioning accepted a symlinked worker secret' >&2
  exit 1
fi

TOPOMARE_MEDIA_RETENTION_ADMIN_DATABASE_URL_FILE="${test_dir}/admin-url" \
TOPOMARE_MEDIA_RETENTION_DATABASE_PASSWORD_FILE="${test_dir}/worker-password" \
  "${runtime_dir}/scripts/provision-database-access.sh" >/dev/null
docker logs "${test_name}" >"${test_dir}/postgres.log" 2>&1
for secret in "${owner_password}" "${activity_password}" "${worker_password_1}"; do
  if grep -Fq "${secret}" "${test_dir}/postgres.log"; then
    echo 'media retention database credential appeared in PostgreSQL logs' >&2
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
    'user=topomare_media_retention_worker' \
    >"${test_dir}/worker-service"
  printf '127.0.0.1:%s:topomare:topomare_media_retention_worker:%s\n' \
    "${port}" "${password}" >"${test_dir}/worker-pgpass"
  chmod 0600 "${test_dir}/worker-service" "${test_dir}/worker-pgpass"
}
worker_query() {
  PGSERVICEFILE="${test_dir}/worker-service" \
  PGPASSFILE="${test_dir}/worker-pgpass" \
  PGSERVICE=worker psql --no-psqlrc -Atc "$1"
}
worker_can_connect() {
  worker_query 'SELECT current_user' 2>/dev/null
}
assert_worker_contract() {
  [[ "$(worker_query 'SELECT rockdev.assert_media_retention_worker_access()')" == t ]]
}
expect_worker_contract_failure() {
  if assert_worker_contract >/dev/null 2>&1; then
    printf 'startup database contract accepted privilege drift: %s\n' "$1" >&2
    exit 1
  fi
}
start_worker_session() {
  PGSERVICEFILE="${test_dir}/worker-service" \
  PGPASSFILE="${test_dir}/worker-pgpass" \
  PGSERVICE=worker psql --no-psqlrc -c 'SELECT pg_sleep(120)' \
    >"${test_dir}/worker-session.log" 2>&1 &
  worker_session_pid=$!
  for attempt in {1..50}; do
    if [[ "$(docker exec "${test_name}" psql -U topomare_owner -d topomare -Atc \
      "SELECT count(*) FROM pg_catalog.pg_stat_activity WHERE usename = 'topomare_media_retention_worker'")" == 1 ]]; then
      return 0
    fi
    sleep 0.1
  done
  echo 'long-lived media retention worker test session did not connect' >&2
  return 1
}
require_worker_session_terminated() {
  local action="$1"
  if wait "${worker_session_pid}"; then
    printf '%s left an existing media retention worker session alive\n' "${action}" >&2
    exit 1
  fi
  worker_session_pid=''
}

write_worker_connection "${worker_password_1}"
[[ "$(worker_can_connect)" == topomare_media_retention_worker ]]
assert_worker_contract
if worker_query 'SELECT count(*) FROM rockdev.media_cleanup_requests' \
  >/dev/null 2>&1; then
  echo 'media retention worker gained direct cleanup table access' >&2
  exit 1
fi
if worker_query \
  "SELECT rockdev.schedule_media_blob_purge('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','forbidden',interval '1 day')" \
  >/dev/null 2>&1; then
  echo 'media retention worker gained an operator function' >&2
  exit 1
fi

docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'GRANT SELECT (id) ON rockdev.outbox TO topomare_media_retention_worker' \
  >/dev/null
expect_worker_contract_failure 'unexpected column SELECT'
docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'REVOKE SELECT (id) ON rockdev.outbox FROM topomare_media_retention_worker' \
  >/dev/null
docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'GRANT EXECUTE ON FUNCTION rockdev.schedule_media_blob_purge(uuid,uuid,text,interval) TO topomare_media_retention_worker' \
  >/dev/null
expect_worker_contract_failure 'unexpected function EXECUTE'
docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'REVOKE EXECUTE ON FUNCTION rockdev.schedule_media_blob_purge(uuid,uuid,text,interval) FROM topomare_media_retention_worker' \
  >/dev/null
docker exec "${test_name}" psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'GRANT CREATE,TEMP ON DATABASE topomare TO topomare_media_retention_worker' \
  >/dev/null
expect_worker_contract_failure 'database CREATE/TEMP'

start_worker_session
printf '%s\n' "${worker_password_2}" >"${test_dir}/worker-password"
TOPOMARE_MEDIA_RETENTION_ADMIN_DATABASE_URL_FILE="${test_dir}/admin-url" \
TOPOMARE_MEDIA_RETENTION_DATABASE_PASSWORD_FILE="${test_dir}/worker-password" \
  "${runtime_dir}/scripts/provision-database-access.sh" >/dev/null
require_worker_session_terminated 'credential rotation'
if worker_can_connect >/dev/null 2>&1; then
  echo 'old media retention worker credential survived rotation' >&2
  exit 1
fi
write_worker_connection "${worker_password_2}"
[[ "$(worker_can_connect)" == topomare_media_retention_worker ]]
assert_worker_contract

start_worker_session
TOPOMARE_MEDIA_RETENTION_ADMIN_DATABASE_URL_FILE="${test_dir}/admin-url" \
  "${runtime_dir}/scripts/revoke-database-access.sh" >/dev/null
require_worker_session_terminated 'credential revocation'
if worker_can_connect >/dev/null 2>&1; then
  echo 'revoked media retention worker credential still connects' >&2
  exit 1
fi

printf 'media retention worker role, secret, rotation, revocation, and self-check contract passed\n'
