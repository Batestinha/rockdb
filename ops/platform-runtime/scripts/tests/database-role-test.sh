#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
repository_root="$(cd -- "${runtime_dir}/../.." && pwd)"
test_dir="$(mktemp -d /tmp/topomare-platform-runtime-db-test.XXXXXX)"
test_name="topomare-runtime-db-test-${test_dir##*.}"
image="${TOPOMARE_RUNTIME_DB_TEST_IMAGE:-postgis/postgis:16-3.4}"

cleanup() {
  docker stop --time 5 "${test_name}" >/dev/null 2>&1 || true
  docker rm "${test_name}" >/dev/null 2>&1 || true
  find "${test_dir}" -depth -delete
}
trap cleanup EXIT

owner_password='test-owner-password-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
runtime_password='test-runtime-password-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
keycloak_password='test-keycloak-password-xxxxxxxxxxxxxxxxxxxxxxxxxxxx'
printf '%s\n' "${owner_password}" >"${test_dir}/owner"
printf '%s\n' "${runtime_password}" >"${test_dir}/runtime"
printf '%s\n' "${keycloak_password}" >"${test_dir}/keycloak"
cp -- "${runtime_dir}/postgres-init.sh" "${test_dir}/postgres-init.sh"
# These disposable bind fixtures are world-readable only inside the private
# mktemp mode-0700 directory so the image's native postgres UID can read them.
# The production validator separately requires numeric per-service ownership
# and mode 0600.
chmod 0644 "${test_dir}/owner" "${test_dir}/runtime" "${test_dir}/keycloak" \
  "${test_dir}/postgres-init.sh"

docker run --detach --name "${test_name}" \
  --tmpfs /var/lib/postgresql/data:rw,noexec,nosuid,nodev \
  --publish 127.0.0.1::5432 \
  --env POSTGRES_DB=topomare \
  --env POSTGRES_USER=topomare_owner \
  --env POSTGRES_PASSWORD_FILE=/run/secrets/owner \
  --env TOPOMARE_RUNTIME_DATABASE_PASSWORD_FILE=/run/secrets/runtime \
  --env TOPOMARE_KEYCLOAK_DATABASE_PASSWORD_FILE=/run/secrets/keycloak \
  --volume "${test_dir}/owner:/run/secrets/owner:ro,z" \
  --volume "${test_dir}/runtime:/run/secrets/runtime:ro,z" \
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

docker exec -i -e "PGPASSWORD=${owner_password}" "${test_name}" \
  psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  <"${runtime_dir}/provision-runtime-access.sql" >/dev/null

(
  cd -- "${repository_root}"
  npm --workspace @topomare/contracts run build >/dev/null
)
(
  cd -- "${repository_root}/services/api"
  TOPOMARE_TEST_DATABASE_URL="postgresql://topomare_owner:${owner_password}@127.0.0.1:${port}/topomare" \
  TOPOMARE_RUNTIME_TEST_DATABASE_URL="postgresql://topomare_runtime:${runtime_password}@127.0.0.1:${port}/topomare" \
    npx vitest run --no-file-parallelism test/catalog-media-import.integration.test.ts >/dev/null
)

docker exec -e "PGPASSWORD=${owner_password}" "${test_name}" \
  psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'CREATE TABLE rockdev.runtime_future_guard (id uuid PRIMARY KEY)' >/dev/null

actual="$(docker exec -e "PGPASSWORD=${runtime_password}" "${test_name}" \
  psql -U topomare_runtime -d topomare -At --set=ON_ERROR_STOP=1 -c "
    SELECT current_user,
           (SELECT NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
                     AND NOT rolreplication AND NOT rolbypassrls
              FROM pg_roles WHERE rolname = current_user),
           has_table_privilege(current_user, 'iam.web_sessions', 'INSERT'),
           has_table_privilege(current_user, 'iam.oidc_login_transactions', 'DELETE'),
           NOT has_table_privilege(current_user, 'iam.users', 'INSERT'),
           NOT has_table_privilege(current_user, 'iam.role_grants', 'UPDATE'),
           has_table_privilege(current_user, 'catalog.publication_proposals', 'INSERT'),
           has_table_privilege(current_user, 'rockdev.development_sites', 'UPDATE'),
           NOT has_schema_privilege(current_user, 'platform', 'USAGE'),
           NOT has_table_privilege(current_user, 'rockdev.runtime_future_guard', 'SELECT'),
           NOT has_table_privilege(current_user, 'rockdev.runtime_future_guard', 'INSERT'),
           has_function_privilege(current_user, 'rockdev.start_topo(uuid,uuid,text)', 'EXECUTE'),
           has_function_privilege(current_user, 'rockdev.schedule_media_blob_purge(uuid,uuid,text,interval)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.review_media_cleanup_request(uuid,uuid,boolean,text,interval)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.cancel_media_cleanup_request(uuid,uuid,text)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.claim_media_cleanup(uuid,interval)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.fail_media_cleanup(uuid,uuid,rockdev.media_cleanup_failure_code)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.complete_media_cleanup(uuid,uuid,jsonb)', 'EXECUTE')
             AND NOT has_table_privilege(current_user, 'rockdev.media_cleanup_requests', 'INSERT,UPDATE,DELETE,TRUNCATE')
             AND NOT has_table_privilege(current_user, 'rockdev.media_cleanup_events', 'INSERT,UPDATE,DELETE,TRUNCATE'),
           NOT has_function_privilege(current_user, 'rockdev.claim_next_drawpile_command(text,integer,integer,integer,integer)', 'EXECUTE'),
           NOT has_function_privilege(current_user, 'rockdev.fail_drawpile_command(bigint,text,text,integer,text,uuid,rockdev.drawpile_command_failure_code,boolean)', 'EXECUTE'),
           NOT has_function_privilege(current_user, 'rockdev.complete_drawpile_document_provision(bigint,text,text,integer,text,uuid,text,bigint,jsonb)', 'EXECUTE'),
           NOT has_function_privilege(current_user, 'rockdev.complete_drawpile_route_layer(bigint,text,text,integer,text,uuid,uuid,text,bigint,jsonb)', 'EXECUTE'),
           NOT has_function_privilege(current_user, 'rockdev.provision_drawpile_identity_alias(uuid,uuid)', 'EXECUTE'),
           NOT has_function_privilege(current_user, 'rockdev.register_mergin_project(text,text,uuid,text,text,uuid,boolean)', 'EXECUTE'),
           has_function_privilege(current_user, 'catalog.canonical_json_sha256(jsonb)', 'EXECUTE')
             AND has_function_privilege(current_user, 'catalog.canonical_json(jsonb)', 'EXECUTE')
             AND has_function_privilege(current_user, 'catalog.deterministic_uuid_v5(text,text)', 'EXECUTE')
             AND has_function_privilege(current_user, 'catalog.length_prefixed_utf8(text)', 'EXECUTE')
             AND has_function_privilege(current_user, 'catalog.lock_rockdev_media_import_source(uuid)', 'EXECUTE')
             AND has_function_privilege(current_user, 'catalog.rockdev_topo_line_evidence_sha256(uuid)', 'EXECUTE')
             AND has_function_privilege(current_user, 'rockdev.export_bundle_has_exact_line_mapping(uuid)', 'EXECUTE')
             AND has_function_privilege(current_user, 'rockdev.export_bundle_is_promotion_usable(uuid)', 'EXECUTE'),
           has_table_privilege(current_user, 'catalog.topos', 'INSERT')
             AND has_table_privilege(current_user, 'catalog.topos', 'UPDATE')
             AND NOT has_table_privilege(current_user, 'catalog.topos', 'DELETE')
             AND NOT has_table_privilege(current_user, 'catalog.topos', 'TRUNCATE')
             AND has_table_privilege(current_user, 'catalog.topo_lines', 'INSERT')
             AND has_table_privilege(current_user, 'catalog.topo_lines', 'DELETE')
             AND NOT has_table_privilege(current_user, 'catalog.topo_lines', 'UPDATE')
             AND NOT has_table_privilege(current_user, 'catalog.topo_lines', 'TRUNCATE'),
           NOT EXISTS (
             SELECT 1
             FROM unnest(ARRAY[
               'catalog.media_assets',
               'catalog.media_import_asset_verifications',
               'catalog.media_import_receipts',
               'catalog.rockdev_topo_line_evidence',
               'catalog.rockdev_topo_media_checkpoints'
             ]) AS immutable_table(name)
             WHERE NOT has_table_privilege(current_user, immutable_table.name, 'INSERT')
                OR has_table_privilege(current_user, immutable_table.name, 'UPDATE')
                OR has_table_privilege(current_user, immutable_table.name, 'DELETE')
                OR has_table_privilege(current_user, immutable_table.name, 'TRUNCATE')
           ),
           NOT EXISTS (
             SELECT 1
             FROM unnest(ARRAY[
               'iam.identity_migration_ledgers',
               'iam.piwigo_user_links',
               'iam.wabp_identity_links'
             ]) AS protected_table(name)
             WHERE has_table_privilege(current_user, protected_table.name, 'INSERT')
                OR has_table_privilege(current_user, protected_table.name, 'UPDATE')
                OR has_table_privilege(current_user, protected_table.name, 'DELETE')
                OR has_table_privilege(current_user, protected_table.name, 'TRUNCATE')
           );
  ")"
[[ "${actual}" == 'topomare_runtime|t|t|t|t|t|t|t|t|t|t|t|t|t|t|t|t|t|t|t|t|t|t' ]] || {
  printf 'unexpected runtime privilege result: %s\n' "${actual}" >&2
  exit 1
}

docker exec -e "PGPASSWORD=${owner_password}" "${test_name}" \
  psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'DROP TABLE rockdev.runtime_future_guard' >/dev/null

if docker exec -e "PGPASSWORD=${runtime_password}" "${test_name}" \
  psql -U topomare_runtime -d topomare_keycloak --set=ON_ERROR_STOP=1 \
  -c 'SELECT 1' >/dev/null 2>&1; then
  echo 'runtime role connected to the Keycloak database' >&2
  exit 1
fi

database_owner="$(docker exec -e "PGPASSWORD=${keycloak_password}" "${test_name}" \
  psql -U topomare_keycloak -d topomare_keycloak -At --set=ON_ERROR_STOP=1 \
  -c "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()")"
[[ "${database_owner}" == topomare_keycloak ]] || {
  echo 'Keycloak database ownership is invalid' >&2
  exit 1
}

printf 'platform runtime database-role contract passed\n'
