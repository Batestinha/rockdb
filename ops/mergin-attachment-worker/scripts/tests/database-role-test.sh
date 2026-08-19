#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
repository_root="$(cd -- "${runtime_dir}/../.." && pwd)"
test_dir="$(mktemp -d /tmp/topomare-mergin-attachment-role.XXXXXX)"
test_name="topomare-mergin-attachment-role-${test_dir##*.}"
image="${TOPOMARE_MERGIN_ATTACHMENT_ROLE_TEST_IMAGE:-postgis/postgis:16-3.4}"
worker_session_pid=''

cleanup() {
  local status=$?
  trap - EXIT
  if [[ -n "${worker_session_pid}" ]]; then
    kill "${worker_session_pid}" >/dev/null 2>&1 || true
    wait "${worker_session_pid}" >/dev/null 2>&1 || true
  fi
  if (( status != 0 )); then
    docker logs --tail 200 "${test_name}" >&2 || true
  fi
  docker stop --time 5 "${test_name}" >/dev/null 2>&1 || true
  docker rm "${test_name}" >/dev/null 2>&1 || true
  find "${test_dir}" -depth -delete
  exit "${status}"
}
trap cleanup EXIT

for command in docker npm psql; do
  command -v "${command}" >/dev/null 2>&1 || {
    printf 'missing Mergin attachment role-test command: %s\n' "${command}" >&2
    exit 1
  }
done

owner_password='attachment-role-owner-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
runtime_password='attachment-role-runtime-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
catalog_password='attachment-role-catalog-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
mergin_password='attachment-role-mergin-yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy'
keycloak_password='attachment-role-keycloak-xxxxxxxxxxxxxxxxxxxxxxxxxxxx'
legacy_worker_password='attachment-role-legacy-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
worker_password_1='attachment-role-worker-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
worker_password_2='attachment-role-worker-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

printf '%s\n' "${owner_password}" >"${test_dir}/owner"
printf '%s\n' "${runtime_password}" >"${test_dir}/runtime"
printf '%s\n' "${catalog_password}" >"${test_dir}/catalog"
printf '%s\n' "${mergin_password}" >"${test_dir}/mergin"
printf '%s\n' "${keycloak_password}" >"${test_dir}/keycloak"
cp -- "${repository_root}/ops/platform-runtime/postgres-init.sh" \
  "${test_dir}/postgres-init.sh"
# The disposable directory is mode 0700. These copies are world-readable only
# so the image's native postgres UID can consume them during initialization.
chmod 0644 "${test_dir}/owner" "${test_dir}/runtime" "${test_dir}/catalog" \
  "${test_dir}/mergin" "${test_dir}/keycloak" "${test_dir}/postgres-init.sh"

docker run --detach --name "${test_name}" \
  --tmpfs /var/lib/postgresql/data:rw,noexec,nosuid,nodev \
  --publish 127.0.0.1::5432 \
  --env POSTGRES_DB=topomare \
  --env POSTGRES_USER=topomare_owner \
  --env POSTGRES_PASSWORD_FILE=/run/secrets/owner \
  --env POSTGRES_HOST_AUTH_METHOD=scram-sha-256 \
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
docker exec -i "${test_name}" psql -U topomare_owner -d topomare \
  --set=ON_ERROR_STOP=1 \
  <"${repository_root}/ops/platform-runtime/provision-runtime-access.sql" >/dev/null

owner_query() {
  docker exec "${test_name}" psql -U topomare_owner -d topomare \
    --no-psqlrc --set=ON_ERROR_STOP=1 -Atc "$1"
}

# Adopt an independently-created role containing every drift category the
# provisioner is required to remove, including global and database-local
# settings. The password crosses the client boundary only as COPY data.
{
  printf '%s\n' \
    '\set ON_ERROR_STOP on' \
    'CREATE TEMP TABLE pg_temp.mergin_attachment_worker_seed_password (value text NOT NULL);' \
    '\copy pg_temp.mergin_attachment_worker_seed_password (value) FROM STDIN' \
    "${legacy_worker_password}" \
    '\.'
  printf '%s\n' \
    'DO $seed$' \
    'DECLARE target_password text;' \
    'BEGIN' \
    '  SELECT value INTO STRICT target_password FROM pg_temp.mergin_attachment_worker_seed_password;' \
    "  EXECUTE format('CREATE ROLE topomare_mergin_attachment_worker LOGIN INHERIT CONNECTION LIMIT 17 PASSWORD %L', target_password);" \
    '  target_password := NULL;' \
    '  TRUNCATE TABLE pg_temp.mergin_attachment_worker_seed_password;' \
    'END;' \
    '$seed$;' \
    'CREATE ROLE topomare_mergin_attachment_legacy_group NOLOGIN;' \
    'GRANT topomare_mergin_attachment_legacy_group TO topomare_mergin_attachment_worker;' \
    'GRANT topomare_mergin_attachment_worker TO topomare_runtime;' \
    "ALTER ROLE topomare_mergin_attachment_worker SET application_name = 'dirty-global';" \
    "ALTER ROLE topomare_mergin_attachment_worker IN DATABASE topomare SET lock_timeout = '2s';" \
    'GRANT CONNECT,CREATE,TEMP ON DATABASE topomare TO topomare_mergin_attachment_worker;' \
    'CREATE TABLE public.mergin_attachment_role_guard (id integer);' \
    'CREATE SEQUENCE public.mergin_attachment_role_guard_sequence;' \
    "CREATE FUNCTION public.mergin_attachment_role_guard() RETURNS integer LANGUAGE sql IMMUTABLE AS 'SELECT 1';" \
    'REVOKE EXECUTE ON FUNCTION public.mergin_attachment_role_guard() FROM PUBLIC;' \
    'GRANT CREATE ON SCHEMA public TO topomare_mergin_attachment_worker;' \
    'GRANT SELECT ON TABLE public.mergin_attachment_role_guard TO topomare_mergin_attachment_worker;' \
    'GRANT UPDATE (id) ON TABLE public.mergin_attachment_role_guard TO topomare_mergin_attachment_worker;' \
    'GRANT USAGE ON SEQUENCE public.mergin_attachment_role_guard_sequence TO topomare_mergin_attachment_worker;' \
    'GRANT EXECUTE ON FUNCTION public.mergin_attachment_role_guard() TO topomare_mergin_attachment_worker;' \
    'GRANT USAGE ON SCHEMA catalog TO topomare_mergin_attachment_worker;' \
    'GRANT SELECT (id) ON rockdev.outbox TO topomare_mergin_attachment_worker;' \
    'GRANT USAGE ON SEQUENCE rockdev.mergin_attachment_import_events_id_seq TO topomare_mergin_attachment_worker;' \
    'GRANT EXECUTE ON FUNCTION rockdev.enqueue_mergin_attachment_import(uuid,uuid,bigint) TO topomare_mergin_attachment_worker;'
} | docker exec -i "${test_name}" psql -U topomare_owner -d topomare \
  --no-psqlrc --file=- >/dev/null

adopted_role_oid="$(owner_query \
  "SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'topomare_mergin_attachment_worker'")"

write_worker_connection() {
  local password="$1"
  printf '%s\n' \
    '[worker]' \
    'host=127.0.0.1' \
    "port=${port}" \
    'dbname=topomare' \
    'user=topomare_mergin_attachment_worker' \
    'sslmode=disable' \
    >"${test_dir}/worker-service"
  printf '127.0.0.1:%s:topomare:topomare_mergin_attachment_worker:%s\n' \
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

provision_worker() {
  local password="$1"
  {
    printf '%s\n' \
      '\set ON_ERROR_STOP on' \
      'CREATE TEMP TABLE pg_temp.mergin_attachment_worker_password_input (value text NOT NULL);' \
      '\copy pg_temp.mergin_attachment_worker_password_input (value) FROM STDIN' \
      "${password}" \
      '\.'
    sed -n '1,$p' "${runtime_dir}/provision-database-access.sql"
  } | docker exec -i "${test_name}" psql -U topomare_owner -d topomare \
    --no-psqlrc --file=- >/dev/null
}

revoke_worker() {
  docker exec -i "${test_name}" psql -U topomare_owner -d topomare \
    --no-psqlrc --set=ON_ERROR_STOP=1 \
    <"${runtime_dir}/revoke-database-access.sql" >/dev/null
}

assert_clean_role() {
  local exact
  exact="$(owner_query "
    WITH worker AS (
      SELECT * FROM pg_catalog.pg_roles
      WHERE rolname = 'topomare_mergin_attachment_worker'
    ), expected_function(function_oid) AS (
      SELECT unnest(ARRAY[
        'rockdev.assert_mergin_attachment_worker_access()'::regprocedure::oid,
        'rockdev.claim_mergin_attachment_import(text,interval)'::regprocedure::oid,
        'rockdev.stage_mergin_attachment_import(uuid,uuid,jsonb,jsonb)'::regprocedure::oid,
        'rockdev.fail_mergin_attachment_import(uuid,uuid,rockdev.mergin_attachment_failure_code)'::regprocedure::oid,
        'rockdev.quarantine_mergin_attachment_import(uuid,uuid,rockdev.mergin_attachment_quarantine_code,jsonb)'::regprocedure::oid,
        'rockdev.bind_mergin_attachment_source_receipt(uuid,uuid,jsonb)'::regprocedure::oid,
        'rockdev.begin_mergin_attachment_promotion(uuid,uuid)'::regprocedure::oid,
        'rockdev.bind_mergin_attachment_protected_receipt(uuid,uuid,jsonb)'::regprocedure::oid,
        'rockdev.bind_mergin_attachment_promotion_rejection(uuid,uuid,jsonb)'::regprocedure::oid,
        'rockdev.resolve_mergin_attachment_import(uuid,uuid)'::regprocedure::oid
      ]::oid[])
    ), executable_function AS (
      SELECT procedure.oid AS function_oid
      FROM pg_catalog.pg_proc AS procedure
      JOIN pg_catalog.pg_namespace AS namespace
        ON namespace.oid = procedure.pronamespace
      CROSS JOIN worker
      WHERE namespace.nspname IN ('iam','catalog','rockdev','audit','platform')
        AND pg_catalog.has_function_privilege(
          worker.rolname, procedure.oid, 'EXECUTE'
        )
    )
    SELECT worker.rolcanlogin
       AND NOT worker.rolinherit
       AND NOT worker.rolsuper
       AND NOT worker.rolcreatedb
       AND NOT worker.rolcreaterole
       AND NOT worker.rolreplication
       AND NOT worker.rolbypassrls
       AND worker.rolconnlimit = 4
       AND (worker.rolvaliduntil IS NULL
         OR worker.rolvaliduntil = 'infinity'::timestamptz)
       AND worker.rolconfig IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.pg_db_role_setting
         WHERE setrole = worker.oid
       )
       AND pg_catalog.has_database_privilege(worker.rolname, 'topomare', 'CONNECT')
       AND NOT pg_catalog.has_database_privilege(worker.rolname, 'topomare', 'CREATE')
       AND NOT pg_catalog.has_database_privilege(worker.rolname, 'topomare', 'TEMP')
       AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.pg_auth_members
         WHERE member = worker.oid OR roleid = worker.oid
       )
       AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.pg_database WHERE datdba = worker.oid
       )
       AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.pg_namespace WHERE nspowner = worker.oid
       )
       AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.pg_class WHERE relowner = worker.oid
       )
       AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.pg_proc WHERE proowner = worker.oid
       )
       AND NOT EXISTS (
         SELECT 1
         FROM pg_catalog.pg_namespace AS namespace
         CROSS JOIN LATERAL pg_catalog.aclexplode(namespace.nspacl) AS privilege
         WHERE namespace.nspname = 'public' AND privilege.grantee = worker.oid
       )
       AND NOT EXISTS (
         SELECT 1
         FROM pg_catalog.pg_class AS relation
         JOIN pg_catalog.pg_namespace AS namespace
           ON namespace.oid = relation.relnamespace
         CROSS JOIN LATERAL pg_catalog.aclexplode(relation.relacl) AS privilege
         WHERE namespace.nspname = 'public' AND privilege.grantee = worker.oid
       )
       AND NOT EXISTS (
         SELECT 1
         FROM pg_catalog.pg_attribute AS attribute
         JOIN pg_catalog.pg_class AS relation ON relation.oid = attribute.attrelid
         JOIN pg_catalog.pg_namespace AS namespace
           ON namespace.oid = relation.relnamespace
         CROSS JOIN LATERAL pg_catalog.aclexplode(attribute.attacl) AS privilege
         WHERE namespace.nspname = 'public' AND privilege.grantee = worker.oid
       )
       AND NOT EXISTS (
         SELECT 1
         FROM pg_catalog.pg_proc AS procedure
         JOIN pg_catalog.pg_namespace AS namespace
           ON namespace.oid = procedure.pronamespace
         CROSS JOIN LATERAL pg_catalog.aclexplode(procedure.proacl) AS privilege
         WHERE namespace.nspname = 'public' AND privilege.grantee = worker.oid
       )
       AND pg_catalog.has_schema_privilege(worker.rolname, 'rockdev', 'USAGE')
       AND NOT pg_catalog.has_schema_privilege(worker.rolname, 'rockdev', 'CREATE')
       AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.pg_namespace AS namespace
         WHERE namespace.nspname IN ('iam','catalog','audit','platform')
           AND (
             pg_catalog.has_schema_privilege(worker.rolname, namespace.oid, 'USAGE')
             OR pg_catalog.has_schema_privilege(worker.rolname, namespace.oid, 'CREATE')
           )
       )
       AND NOT EXISTS (
         SELECT 1
         FROM pg_catalog.pg_class AS relation
         JOIN pg_catalog.pg_namespace AS namespace
           ON namespace.oid = relation.relnamespace
         WHERE namespace.nspname IN ('iam','catalog','rockdev','audit','platform')
           AND relation.relkind IN ('r','p','v','m','f')
           AND (
             pg_catalog.has_table_privilege(
               worker.rolname, relation.oid,
               'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'
             )
             OR pg_catalog.has_any_column_privilege(
               worker.rolname, relation.oid, 'SELECT,INSERT,UPDATE,REFERENCES'
             )
           )
       )
       AND NOT EXISTS (
         SELECT 1
         FROM pg_catalog.pg_class AS sequence
         JOIN pg_catalog.pg_namespace AS namespace
           ON namespace.oid = sequence.relnamespace
         WHERE namespace.nspname IN ('iam','catalog','rockdev','audit','platform')
           AND CASE WHEN sequence.relkind = 'S' THEN
             pg_catalog.has_sequence_privilege(
               worker.rolname, sequence.oid, 'SELECT,USAGE,UPDATE'
             )
           ELSE false END
       )
       AND (SELECT count(*) FROM executable_function) = 10
       AND NOT EXISTS (
         SELECT function_oid FROM executable_function
         EXCEPT SELECT function_oid FROM expected_function
       )
       AND NOT EXISTS (
         SELECT function_oid FROM expected_function
         EXCEPT SELECT function_oid FROM executable_function
       )
    FROM worker;
  ")"
  [[ "${exact}" == t ]] || {
    printf 'Mergin attachment worker role did not converge exactly: %s\n' \
      "${exact}" >&2
    exit 1
  }
}

assert_worker_contract() {
  [[ "$(worker_query 'SELECT rockdev.assert_mergin_attachment_worker_access()')" == t ]]
}

expect_worker_contract_failure() {
  if assert_worker_contract >/dev/null 2>&1; then
    printf 'attachment startup contract accepted drift: %s\n' "$1" >&2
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
    if [[ "$(owner_query \
      "SELECT count(*) FROM pg_catalog.pg_stat_activity WHERE usename = 'topomare_mergin_attachment_worker'")" == 1 ]]; then
      return 0
    fi
    sleep 0.1
  done
  printf '%s\n' 'long-lived Mergin attachment worker session did not connect' >&2
  return 1
}

require_worker_session_terminated() {
  local action="$1"
  if wait "${worker_session_pid}"; then
    printf '%s left an attachment worker database session alive\n' "${action}" >&2
    exit 1
  fi
  worker_session_pid=''
}

write_worker_connection "${legacy_worker_password}"
[[ "$(worker_can_connect)" == topomare_mergin_attachment_worker ]]

owner_query "ALTER DATABASE topomare SET log_statement = 'all'" >/dev/null
provision_worker "${worker_password_1}"
docker logs "${test_name}" >"${test_dir}/postgres.log" 2>&1
for secret in "${legacy_worker_password}" "${worker_password_1}"; do
  if grep -Fq "${secret}" "${test_dir}/postgres.log"; then
    printf '%s\n' 'Mergin attachment database credential appeared in PostgreSQL logs' >&2
    exit 1
  fi
done

current_role_oid="$(owner_query \
  "SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'topomare_mergin_attachment_worker'")"
[[ "${current_role_oid}" == "${adopted_role_oid}" ]]
if worker_can_connect >/dev/null 2>&1; then
  printf '%s\n' 'legacy Mergin attachment worker credential survived adoption' >&2
  exit 1
fi
write_worker_connection "${worker_password_1}"
[[ "$(worker_can_connect)" == topomare_mergin_attachment_worker ]]
assert_clean_role
assert_worker_contract

if worker_query 'SELECT count(*) FROM rockdev.mergin_attachment_imports' \
  >/dev/null 2>&1; then
  printf '%s\n' 'attachment worker gained direct import-ledger table access' >&2
  exit 1
fi
if worker_query \
  "SELECT rockdev.enqueue_mergin_attachment_import('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',1)" \
  >/dev/null 2>&1; then
  printf '%s\n' 'attachment worker gained the reconciler enqueue authority' >&2
  exit 1
fi
if worker_query 'SELECT count(*) FROM public.mergin_attachment_role_guard' \
  >/dev/null 2>&1; then
  printf '%s\n' 'attachment worker retained a direct public table grant' >&2
  exit 1
fi
if worker_query "SELECT nextval('public.mergin_attachment_role_guard_sequence')" \
  >/dev/null 2>&1; then
  printf '%s\n' 'attachment worker retained a direct public sequence grant' >&2
  exit 1
fi
if worker_query 'SELECT public.mergin_attachment_role_guard()' \
  >/dev/null 2>&1; then
  printf '%s\n' 'attachment worker retained a direct public function grant' >&2
  exit 1
fi

# Prove runtime self-check detection and provisioning convergence for settings
# and function drift introduced after initial adoption.
owner_query \
  "ALTER ROLE topomare_mergin_attachment_worker SET application_name = 'dirty-again'" \
  >/dev/null
owner_query \
  "ALTER ROLE topomare_mergin_attachment_worker IN DATABASE topomare SET lock_timeout = '4s'" \
  >/dev/null
owner_query \
  'GRANT EXECUTE ON FUNCTION rockdev.enqueue_mergin_attachment_import(uuid,uuid,bigint) TO topomare_mergin_attachment_worker' \
  >/dev/null
expect_worker_contract_failure 'global/per-database settings and unexpected function'

start_worker_session
provision_worker "${worker_password_2}"
require_worker_session_terminated 'credential rotation'
if worker_can_connect >/dev/null 2>&1; then
  printf '%s\n' 'old Mergin attachment worker credential survived rotation' >&2
  exit 1
fi
write_worker_connection "${worker_password_2}"
[[ "$(worker_can_connect)" == topomare_mergin_attachment_worker ]]
assert_clean_role
assert_worker_contract

start_worker_session
revoke_worker
require_worker_session_terminated 'credential revocation'
if worker_can_connect >/dev/null 2>&1; then
  printf '%s\n' 'revoked Mergin attachment worker credential still connects' >&2
  exit 1
fi

revoked_exact="$(owner_query "
  SELECT NOT worker.rolcanlogin
     AND NOT worker.rolinherit
     AND NOT worker.rolsuper
     AND NOT worker.rolcreatedb
     AND NOT worker.rolcreaterole
     AND NOT worker.rolreplication
     AND NOT worker.rolbypassrls
     AND worker.rolconnlimit = 4
     AND worker.rolpassword IS NULL
     AND role_view.rolconfig IS NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_db_role_setting
       WHERE setrole = worker.oid
     )
     AND NOT pg_catalog.has_database_privilege(worker.rolname, 'topomare', 'CONNECT')
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_auth_members
       WHERE member = worker.oid OR roleid = worker.oid
     )
     AND NOT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_namespace AS namespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(namespace.nspacl) AS privilege
       WHERE namespace.nspname = 'public' AND privilege.grantee = worker.oid
     )
     AND NOT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_class AS relation
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(relation.relacl) AS privilege
       WHERE namespace.nspname = 'public' AND privilege.grantee = worker.oid
     )
     AND NOT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_attribute AS attribute
       JOIN pg_catalog.pg_class AS relation ON relation.oid = attribute.attrelid
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(attribute.attacl) AS privilege
       WHERE namespace.nspname = 'public' AND privilege.grantee = worker.oid
     )
     AND NOT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_proc AS procedure
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(procedure.proacl) AS privilege
       WHERE namespace.nspname = 'public' AND privilege.grantee = worker.oid
     )
  FROM pg_catalog.pg_authid AS worker
  JOIN pg_catalog.pg_roles AS role_view ON role_view.oid = worker.oid
  WHERE worker.rolname = 'topomare_mergin_attachment_worker';
")"
[[ "${revoked_exact}" == t ]]
[[ "$(owner_query 'SELECT current_user')" == topomare_owner ]]

printf '%s\n' \
  'Mergin attachment worker adopted-role, settings, ten-function, rotation, and revocation contract passed.'
