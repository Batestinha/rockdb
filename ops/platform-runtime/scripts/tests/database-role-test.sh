#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
repository_root="$(cd -- "${runtime_dir}/../.." && pwd)"
test_dir="$(mktemp -d /tmp/topomare-platform-runtime-db-test.XXXXXX)"
test_name="topomare-runtime-db-test-${test_dir##*.}"
image="${TOPOMARE_RUNTIME_DB_TEST_IMAGE:-postgis/postgis:16-3.4}"

cleanup() {
  local status=$?
  if (( status != 0 )); then
    docker logs --tail 200 "${test_name}" >&2 || true
  fi
  docker stop --time 5 "${test_name}" >/dev/null 2>&1 || true
  docker rm "${test_name}" >/dev/null 2>&1 || true
  find "${test_dir}" -depth -delete
}
trap cleanup EXIT

owner_password='test-owner-password-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
legacy_runtime_password='test-legacy-runtime-password-xxxxxxxxxxxxxxxxxxxxxx'
legacy_catalog_password='test-legacy-catalog-password-xxxxxxxxxxxxxxxxxxxxxx'
legacy_mergin_password='test-legacy-mergin-password-xxxxxxxxxxxxxxxxxxxxxxx'
adopted_runtime_password='test-adopted-runtime-password-xxxxxxxxxxxxxxxxxxxxx'
adopted_catalog_password='test-adopted-catalog-password-xxxxxxxxxxxxxxxxxxxxx'
adopted_mergin_password='test-adopted-mergin-password-xxxxxxxxxxxxxxxxxxxxxx'
runtime_password='test-runtime-password-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
catalog_password='test-catalog-password-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
mergin_password='test-mergin-password-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
keycloak_password='test-keycloak-password-xxxxxxxxxxxxxxxxxxxxxxxxxxxx'
printf '%s\n' "${owner_password}" >"${test_dir}/owner"
printf '%s\n' "${legacy_runtime_password}" >"${test_dir}/runtime"
printf '%s\n' "${legacy_catalog_password}" >"${test_dir}/catalog"
printf '%s\n' "${legacy_mergin_password}" >"${test_dir}/mergin"
printf '%s\n' "${keycloak_password}" >"${test_dir}/keycloak"
cp -- "${runtime_dir}/postgres-init.sh" "${test_dir}/postgres-init.sh"
# These disposable bind fixtures are world-readable only inside the private
# mktemp mode-0700 directory so the image's native postgres UID can read them.
# The production validator separately requires numeric per-service ownership
# and mode 0600.
chmod 0644 "${test_dir}/owner" "${test_dir}/runtime" "${test_dir}/catalog" \
  "${test_dir}/mergin" \
  "${test_dir}/keycloak" \
  "${test_dir}/postgres-init.sh"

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

# Rehearse an existing cluster from before the two dedicated roles existed.
# The empty-PGDATA initializer is deliberately not reused for adoption.
docker exec -e "PGPASSWORD=${owner_password}" "${test_name}" \
  psql -h 127.0.0.1 -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 -c "
    DROP ROLE topomare_catalog_publisher;
    DROP ROLE topomare_mergin_worker;
    CREATE ROLE topomare_legacy_membership;
    GRANT topomare_legacy_membership TO topomare_runtime;
    GRANT CREATE, TEMPORARY ON DATABASE topomare TO topomare_runtime;
    GRANT CREATE ON SCHEMA public TO topomare_runtime;
    ALTER ROLE topomare_runtime INHERIT;
    ALTER ROLE topomare_runtime SET statement_timeout = '3s';
    ALTER ROLE topomare_runtime IN DATABASE topomare SET lock_timeout = '2s';
  " >/dev/null
printf '%s\n' "${adopted_runtime_password}" >"${test_dir}/runtime"
printf '%s\n' "${adopted_catalog_password}" >"${test_dir}/catalog"
printf '%s\n' "${adopted_mergin_password}" >"${test_dir}/mergin"
chmod 0600 "${test_dir}/owner" "${test_dir}/runtime" "${test_dir}/catalog" \
  "${test_dir}/mergin"

run_service_role_provisioner() {
  TOPOMARE_DATABASE_HOST=127.0.0.1 \
  TOPOMARE_DATABASE_PORT="${port}" \
  TOPOMARE_POSTGRES_OWNER_PASSWORD_FILE="${test_dir}/owner" \
  TOPOMARE_RUNTIME_DATABASE_PASSWORD_FILE="${test_dir}/runtime" \
  TOPOMARE_CATALOG_DATABASE_PASSWORD_FILE="${test_dir}/catalog" \
  TOPOMARE_MERGIN_WORKER_DATABASE_PASSWORD_FILE="${test_dir}/mergin" \
  TOPOMARE_SERVICE_DATABASE_ROLES_CONTRACT_FILE="${runtime_dir}/provision-service-database-roles.sql" \
    "${runtime_dir}/scripts/provision-service-database-roles.sh" >/dev/null
}

assert_database_login() {
  local role_name="$1"
  local role_password="$2"
  PGPASSWORD="${role_password}" psql -h 127.0.0.1 -p "${port}" \
    -U "${role_name}" -d topomare --set=ON_ERROR_STOP=1 -c 'SELECT 1' >/dev/null
}

assert_database_login_fails() {
  local role_name="$1"
  local role_password="$2"
  if PGPASSWORD="${role_password}" psql -h 127.0.0.1 -p "${port}" \
    -U "${role_name}" -d topomare --set=ON_ERROR_STOP=1 \
      -c 'SELECT 1' >/dev/null 2>&1; then
    printf 'obsolete password still authenticates for %s\n' "${role_name}" >&2
    exit 1
  fi
}

run_service_role_provisioner
assert_database_login topomare_runtime "${adopted_runtime_password}"
assert_database_login topomare_catalog_publisher "${adopted_catalog_password}"
assert_database_login topomare_mergin_worker "${adopted_mergin_password}"
assert_database_login_fails topomare_runtime "${legacy_runtime_password}"
role_oids_before_rotation="$(docker exec -e "PGPASSWORD=${owner_password}" "${test_name}" \
  psql -h 127.0.0.1 -U topomare_owner -d topomare -At --set=ON_ERROR_STOP=1 \
    -c "SELECT string_agg(oid::text, ',' ORDER BY rolname) FROM pg_roles WHERE rolname IN ('topomare_runtime','topomare_catalog_publisher','topomare_mergin_worker')")"

printf '%s\n' "${runtime_password}" >"${test_dir}/runtime"
printf '%s\n' "${catalog_password}" >"${test_dir}/catalog"
printf '%s\n' "${mergin_password}" >"${test_dir}/mergin"
run_service_role_provisioner
assert_database_login_fails topomare_runtime "${adopted_runtime_password}"
assert_database_login_fails topomare_catalog_publisher "${adopted_catalog_password}"
assert_database_login_fails topomare_mergin_worker "${adopted_mergin_password}"
assert_database_login topomare_runtime "${runtime_password}"
assert_database_login topomare_catalog_publisher "${catalog_password}"
assert_database_login topomare_mergin_worker "${mergin_password}"
role_oids_after_rotation="$(docker exec -e "PGPASSWORD=${owner_password}" "${test_name}" \
  psql -h 127.0.0.1 -U topomare_owner -d topomare -At --set=ON_ERROR_STOP=1 \
    -c "SELECT string_agg(oid::text, ',' ORDER BY rolname) FROM pg_roles WHERE rolname IN ('topomare_runtime','topomare_catalog_publisher','topomare_mergin_worker')")"
[[ "${role_oids_after_rotation}" == "${role_oids_before_rotation}" ]] || {
  printf 'service role rotation replaced an adopted role\n' >&2
  exit 1
}
role_shape="$(docker exec -e "PGPASSWORD=${owner_password}" "${test_name}" \
  psql -h 127.0.0.1 -U topomare_owner -d topomare -At --set=ON_ERROR_STOP=1 -c "
    SELECT count(*) = 3
       AND bool_and(rolcanlogin AND NOT rolinherit AND NOT rolsuper
         AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication
         AND NOT rolbypassrls AND rolconnlimit = -1 AND rolconfig IS NULL)
       AND NOT EXISTS (
         SELECT 1 FROM pg_auth_members AS membership
         JOIN pg_roles AS member_role ON member_role.oid = membership.member
         JOIN pg_roles AS granted_role ON granted_role.oid = membership.roleid
         WHERE member_role.rolname IN ('topomare_runtime','topomare_catalog_publisher','topomare_mergin_worker')
            OR granted_role.rolname IN ('topomare_runtime','topomare_catalog_publisher','topomare_mergin_worker')
       )
       AND NOT EXISTS (
         SELECT 1 FROM pg_db_role_setting AS role_setting
         JOIN pg_roles AS configured_role ON configured_role.oid = role_setting.setrole
         WHERE configured_role.rolname IN ('topomare_runtime','topomare_catalog_publisher','topomare_mergin_worker')
       )
    FROM pg_roles
    WHERE rolname IN ('topomare_runtime','topomare_catalog_publisher','topomare_mergin_worker');
  ")"
[[ "${role_shape}" == t ]] || {
  printf 'service role adoption did not restore exact attributes/configuration\n' >&2
  exit 1
}

(
  cd -- "${repository_root}"
  TOPOMARE_DATABASE_URL="postgresql://topomare_owner:${owner_password}@127.0.0.1:${port}/topomare" \
    npm run db:migrate >/dev/null
)

# Rehearse convergence from historical per-column grants. A table-level
# REVOKE does not clear these ACLs, so the access provisioner must scrub them
# before rebuilding the exact service-role allowlists.
docker exec -e "PGPASSWORD=${owner_password}" "${test_name}" \
  psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 -c "
    GRANT SELECT (id) ON
      rockdev.mergin_provisioning_runs,
      rockdev.mergin_provisioning_operations
    TO topomare_runtime, topomare_catalog_publisher, topomare_mergin_worker;
    GRANT SELECT (id) ON catalog.media_reconciliation_runs
    TO topomare_runtime, topomare_catalog_publisher, topomare_mergin_worker;
    GRANT SELECT (run_id) ON catalog.media_quarantine_events
    TO topomare_runtime, topomare_catalog_publisher, topomare_mergin_worker;
  " >/dev/null

docker exec -i -e "PGPASSWORD=${owner_password}" "${test_name}" \
  psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  <"${runtime_dir}/provision-runtime-access.sql" >/dev/null

database_schema_authority="$(docker exec -e "PGPASSWORD=${owner_password}" "${test_name}" \
  psql -U topomare_owner -d topomare -At --set=ON_ERROR_STOP=1 -c "
    SELECT bool_and(has_database_privilege(role_name, 'topomare', 'CONNECT'))
       AND NOT bool_or(has_database_privilege(role_name, 'topomare', 'CREATE'))
       AND NOT bool_or(has_database_privilege(role_name, 'topomare', 'TEMP'))
       AND NOT EXISTS (
         SELECT 1
         FROM unnest(ARRAY['topomare_runtime','topomare_catalog_publisher','topomare_mergin_worker'])
           AS service_role(role_name)
         CROSS JOIN unnest(ARRAY['public','iam','catalog','rockdev','audit','platform'])
           AS protected_schema(schema_name)
         WHERE has_schema_privilege(
           service_role.role_name, protected_schema.schema_name, 'CREATE'
         )
       )
    FROM unnest(ARRAY['topomare_runtime','topomare_catalog_publisher','topomare_mergin_worker'])
      AS service_role(role_name);
  ")"
[[ "${database_schema_authority}" == t ]] || {
  printf 'service role database/schema authority was not normalized: %s\n' \
    "${database_schema_authority}" >&2
  exit 1
}

(
  cd -- "${repository_root}"
  npm --workspace @topomare/contracts run build >/dev/null
)
(
  cd -- "${repository_root}/services/api"
  TOPOMARE_TEST_DATABASE_URL="postgresql://topomare_owner:${owner_password}@127.0.0.1:${port}/topomare" \
  TOPOMARE_CATALOG_TEST_DATABASE_URL="postgresql://topomare_catalog_publisher:${catalog_password}@127.0.0.1:${port}/topomare" \
    npx vitest run --no-file-parallelism test/catalog-media-import.integration.test.ts >/dev/null
)
(
  cd -- "${repository_root}/services/api"
  TOPOMARE_RUNTIME_TEST_DATABASE_URL="postgresql://topomare_runtime:${runtime_password}@127.0.0.1:${port}/topomare" \
  TOPOMARE_CATALOG_TEST_DATABASE_URL="postgresql://topomare_catalog_publisher:${catalog_password}@127.0.0.1:${port}/topomare" \
    npx vitest run --no-file-parallelism test/readiness.integration.test.ts >/dev/null
)
(
  cd -- "${repository_root}/services/api"
  TOPOMARE_TEST_DATABASE_URL="postgresql://topomare_owner:${owner_password}@127.0.0.1:${port}/topomare" \
  TOPOMARE_MERGIN_TEST_DATABASE_URL="postgresql://topomare_mergin_worker:${mergin_password}@127.0.0.1:${port}/topomare" \
    npx vitest run --no-file-parallelism \
      test/mergin-reconciliation.integration.test.ts \
      test/mergin-poller-service.integration.test.ts >/dev/null
)

docker exec -e "PGPASSWORD=${owner_password}" "${test_name}" \
  psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'CREATE TABLE rockdev.runtime_future_guard (id uuid PRIMARY KEY); CREATE TABLE catalog.publisher_future_guard (id uuid PRIMARY KEY);' >/dev/null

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
           NOT EXISTS (
             SELECT 1 FROM pg_tables
             WHERE schemaname = 'catalog'
               AND has_table_privilege(
                 current_user,
                 quote_ident(schemaname) || '.' || quote_ident(tablename),
                 'INSERT,UPDATE,DELETE,TRUNCATE'
               )
           ),
           has_table_privilege(current_user, 'rockdev.development_sites', 'UPDATE'),
           NOT has_schema_privilege(current_user, 'platform', 'USAGE'),
           NOT has_table_privilege(current_user, 'rockdev.runtime_future_guard', 'SELECT'),
           NOT has_table_privilege(current_user, 'rockdev.runtime_future_guard', 'INSERT'),
           has_function_privilege(current_user, 'rockdev.start_topo(uuid,uuid,text)', 'EXECUTE'),
           has_function_privilege(current_user, 'rockdev.schedule_media_blob_purge(uuid,uuid,text,interval)', 'EXECUTE')
             AND has_function_privilege(current_user, 'rockdev.drawpile_route_layer_name(text,text)', 'EXECUTE')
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
           NOT has_function_privilege(current_user, 'rockdev.register_mergin_project(text,text,uuid,text,text,uuid,bigint,boolean)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.apply_mergin_account_projection(uuid,text,bigint,text,uuid,bigint)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.apply_mergin_project_membership(text,uuid,bigint,text,uuid,bigint)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.revoke_mergin_project_membership(text,uuid,uuid,text,bigint)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.disable_mergin_account_projection(uuid,uuid,text,bigint)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.begin_mergin_provisioning_run(text,jsonb,text,text,integer,boolean,uuid)', 'EXECUTE')
             AND NOT has_table_privilege(current_user, 'rockdev.mergin_provisioning_runs', 'SELECT')
             AND NOT has_table_privilege(current_user, 'rockdev.mergin_provisioning_operations', 'SELECT')
             AND NOT has_function_privilege(current_user, 'rockdev.activate_mergin_project(text,uuid)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.disable_mergin_project(text,uuid,text)', 'EXECUTE'),
           has_function_privilege(current_user, 'catalog.submit_sealed_rockdev_proposal(uuid,text)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'iam.rockdev_mergin_intake_is_enabled()', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'catalog.lock_rockdev_media_import_source(uuid)', 'EXECUTE')
             AND has_function_privilege(current_user, 'rockdev.export_bundle_has_exact_line_mapping(uuid)', 'EXECUTE')
             AND has_function_privilege(current_user, 'rockdev.export_bundle_is_promotion_usable(uuid)', 'EXECUTE'),
           NOT has_table_privilege(current_user, 'catalog.publisher_future_guard', 'SELECT')
             AND NOT has_table_privilege(current_user, 'catalog.publisher_future_guard', 'INSERT'),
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
[[ "${actual}" == 'topomare_runtime|t|t|t|t|t|t|t|t|t|t|t|t|t|t|t|t|t|t|t|t|t' ]] || {
  printf 'unexpected runtime privilege result: %s\n' "${actual}" >&2
  exit 1
}

actual="$(docker exec -e "PGPASSWORD=${catalog_password}" "${test_name}" \
  psql -U topomare_catalog_publisher -d topomare -At --set=ON_ERROR_STOP=1 -c "
    SELECT current_user,
           (SELECT NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
                     AND NOT rolreplication AND NOT rolbypassrls
              FROM pg_roles WHERE rolname = current_user),
           has_table_privilege(current_user, 'catalog.publication_proposals', 'SELECT,INSERT,UPDATE')
             AND NOT has_table_privilege(current_user, 'catalog.publication_proposals', 'DELETE,TRUNCATE'),
           has_table_privilege(current_user, 'catalog.topos', 'INSERT,UPDATE')
             AND NOT has_table_privilege(current_user, 'catalog.topos', 'DELETE,TRUNCATE')
             AND has_table_privilege(current_user, 'catalog.topo_lines', 'INSERT,DELETE')
             AND NOT has_table_privilege(current_user, 'catalog.topo_lines', 'UPDATE,TRUNCATE'),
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
                OR has_table_privilege(current_user, immutable_table.name, 'UPDATE,DELETE,TRUNCATE')
           ),
           NOT EXISTS (
             SELECT 1 FROM pg_tables
             WHERE schemaname IN ('iam', 'rockdev')
               AND has_table_privilege(
                 current_user,
                 quote_ident(schemaname) || '.' || quote_ident(tablename),
                 'INSERT,UPDATE,DELETE,TRUNCATE'
               )
           ),
           has_table_privilege(current_user, 'audit.events', 'INSERT')
             AND NOT has_table_privilege(current_user, 'audit.events', 'UPDATE,DELETE,TRUNCATE'),
           has_sequence_privilege(current_user, 'catalog.outbox_id_seq', 'USAGE,SELECT')
             AND has_sequence_privilege(current_user, 'catalog.source_observations_id_seq', 'USAGE,SELECT'),
           has_function_privilege(current_user, 'catalog.lock_rockdev_media_import_source(uuid)', 'EXECUTE')
             AND has_function_privilege(current_user, 'catalog.rockdev_topo_line_evidence_sha256(uuid)', 'EXECUTE')
             AND has_function_privilege(current_user, 'rockdev.export_bundle_is_promotion_usable(uuid)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'iam.rockdev_mergin_intake_is_enabled()', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'iam.has_effective_global_permission(uuid,text,text)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'catalog.submit_sealed_rockdev_proposal(uuid,text)', 'EXECUTE'),
           NOT has_table_privilege(current_user, 'catalog.publisher_future_guard', 'SELECT,INSERT'),
           NOT has_schema_privilege(current_user, 'platform', 'USAGE')
             AND NOT has_table_privilege(current_user, 'rockdev.mergin_provisioning_runs', 'SELECT')
             AND NOT has_table_privilege(current_user, 'rockdev.mergin_provisioning_operations', 'SELECT');
  ")"
[[ "${actual}" == 'topomare_catalog_publisher|t|t|t|t|t|t|t|t|t|t' ]] || {
  printf 'unexpected Catalog publisher privilege result: %s\n' "${actual}" >&2
  exit 1
}

actual="$(docker exec -e "PGPASSWORD=${mergin_password}" "${test_name}" \
  psql -U topomare_mergin_worker -d topomare -At --set=ON_ERROR_STOP=1 -c "
    WITH expected_update(table_name, column_names) AS (
      VALUES
        ('areas', ARRAY['parent_id','name','current_source_version']::text[]),
        ('boulders', ARRAY['site_id','name','notes','current_source_version']::text[]),
        ('development_sites', ARRAY['area_id','name','location','current_state','current_state_version','current_potential','current_source_version']::text[]),
        ('intake_batches', ARRAY['outcome','applied_count','quarantined_count','finalized_at']::text[]),
        ('mergin_poll_attempts', ARRAY['finalized_at','outcome','intake_batch_id','change_count','applied_count','quarantined_count','error_kind','error_code','failure_fingerprint_sha256','consecutive_failure_count','retry_not_before']::text[]),
        ('mergin_projects', ARRAY['last_reconciled_version','last_changeset_sha256','last_reconciled_at','last_reconciled_batch_id']::text[]),
        ('photo_submissions', ARRAY['boulder_id','relative_path','submitted_sha256','submitted_byte_size','submitted_mime_type','submitted_width','submitted_height','source_version','captured_at']::text[])
    )
    SELECT current_user,
           (SELECT NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
                     AND NOT rolinherit AND NOT rolreplication AND NOT rolbypassrls
              FROM pg_roles WHERE rolname = current_user),
           NOT has_schema_privilege(current_user, 'catalog', 'USAGE'),
           NOT has_table_privilege(current_user, 'rockdev.promotion_snapshots', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
           has_table_privilege(current_user, 'iam.applications', 'SELECT')
             AND has_table_privilege(current_user, 'iam.users', 'SELECT')
             AND NOT has_table_privilege(current_user, 'iam.users', 'INSERT,UPDATE,DELETE,TRUNCATE'),
           has_table_privilege(current_user, 'rockdev.mergin_projects', 'SELECT')
             AND NOT has_table_privilege(current_user, 'rockdev.mergin_projects', 'INSERT,UPDATE,DELETE,TRUNCATE'),
           has_table_privilege(current_user, 'rockdev.mergin_poll_attempts', 'SELECT,INSERT')
             AND NOT has_table_privilege(current_user, 'rockdev.mergin_poll_attempts', 'UPDATE,DELETE,TRUNCATE'),
           has_table_privilege(current_user, 'rockdev.intake_batches', 'SELECT,INSERT')
             AND has_table_privilege(current_user, 'rockdev.quarantined_changes', 'SELECT,INSERT')
             AND has_table_privilege(current_user, 'rockdev.accepted_events', 'SELECT,INSERT'),
           has_table_privilege(current_user, 'rockdev.areas', 'SELECT,INSERT')
             AND has_table_privilege(current_user, 'rockdev.development_sites', 'SELECT,INSERT')
             AND has_table_privilege(current_user, 'rockdev.boulders', 'SELECT,INSERT')
             AND has_table_privilege(current_user, 'rockdev.photo_submissions', 'SELECT,INSERT')
             AND NOT has_table_privilege(current_user, 'rockdev.areas', 'UPDATE')
             AND NOT has_table_privilege(current_user, 'rockdev.development_sites', 'UPDATE')
             AND NOT has_table_privilege(current_user, 'rockdev.boulders', 'UPDATE')
             AND NOT has_table_privilege(current_user, 'rockdev.photo_submissions', 'UPDATE'),
           NOT EXISTS (
             SELECT 1
             FROM expected_update AS expected
             CROSS JOIN LATERAL unnest(expected.column_names) AS expected_column(name)
             WHERE NOT has_column_privilege(
               current_user,
               format('%I.%I', 'rockdev', expected.table_name),
               expected_column.name,
               'UPDATE'
             )
           ),
           NOT EXISTS (
             SELECT 1
             FROM pg_attribute AS attribute
             JOIN pg_class AS relation ON relation.oid = attribute.attrelid
             JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
             WHERE namespace.nspname = 'rockdev'
               AND relation.relkind IN ('r', 'p')
               AND attribute.attnum > 0
               AND NOT attribute.attisdropped
               AND has_column_privilege(current_user, relation.oid, attribute.attname, 'UPDATE')
               AND NOT EXISTS (
                 SELECT 1
                 FROM expected_update AS expected
                 WHERE expected.table_name = relation.relname
                   AND attribute.attname = ANY (expected.column_names)
               )
           ),
           NOT EXISTS (
             SELECT 1 FROM pg_tables
             WHERE schemaname = 'rockdev'
               AND tablename <> ALL (ARRAY[
                 'accepted_events', 'areas', 'boulders', 'development_sites',
                 'intake_batches', 'mergin_poll_attempts', 'mergin_projects',
                 'outbox', 'photo_submissions', 'quarantined_changes',
                 'scouting_visits', 'site_state_events'
               ])
               AND has_table_privilege(
                 current_user,
                 quote_ident(schemaname) || '.' || quote_ident(tablename),
                 'INSERT,UPDATE,DELETE,TRUNCATE'
               )
           ),
           has_table_privilege(current_user, 'audit.events', 'INSERT')
             AND NOT has_table_privilege(current_user, 'audit.events', 'SELECT,UPDATE,DELETE,TRUNCATE'),
           has_function_privilege(current_user, 'iam.rockdev_mergin_intake_is_enabled()', 'EXECUTE')
             AND has_function_privilege(current_user, 'iam.has_effective_global_permission(uuid,text,text)', 'EXECUTE')
             AND has_function_privilege(current_user, 'rockdev.drawpile_route_layer_name(text,text)', 'EXECUTE')
             AND has_function_privilege(current_user, 'rockdev.enqueue_mergin_attachment_import(uuid,uuid,bigint)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.bump_site_aggregate_revision(uuid)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.bump_site_for_child_change()', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.bump_sites_for_area_change()', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.register_mergin_project(text,text,uuid,text,text,uuid,bigint,boolean)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.apply_mergin_account_projection(uuid,text,bigint,text,uuid,bigint)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.apply_mergin_project_membership(text,uuid,bigint,text,uuid,bigint)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.revoke_mergin_project_membership(text,uuid,uuid,text,bigint)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.disable_mergin_account_projection(uuid,uuid,text,bigint)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.begin_mergin_provisioning_run(text,jsonb,text,text,integer,boolean,uuid)', 'EXECUTE')
             AND NOT has_table_privilege(current_user, 'rockdev.mergin_provisioning_runs', 'SELECT')
             AND NOT has_table_privilege(current_user, 'rockdev.mergin_provisioning_operations', 'SELECT')
             AND NOT has_function_privilege(current_user, 'rockdev.activate_mergin_project(text,uuid)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.disable_mergin_project(text,uuid,text)', 'EXECUTE')
             AND NOT has_function_privilege(current_user, 'rockdev.start_topo(uuid,uuid,text)', 'EXECUTE'),
           NOT has_table_privilege(current_user, 'rockdev.runtime_future_guard', 'SELECT,INSERT'),
           NOT has_schema_privilege(current_user, 'platform', 'USAGE');
  ")"
[[ "${actual}" == 'topomare_mergin_worker|t|t|t|t|t|t|t|t|t|t|t|t|t|t|t' ]] || {
  printf 'unexpected Mergin worker privilege result: %s\n' "${actual}" >&2
  exit 1
}

# Both service roles insert non-Drawpile evidence into rockdev.outbox. Its
# Drawpile identity CHECK references this pure immutable naming helper, so an
# exact EXECUTE grant is required even when the inserted topic is not Drawpile.
for outbox_role_and_password in \
  "topomare_runtime:${runtime_password}" \
  "topomare_mergin_worker:${mergin_password}"; do
  outbox_role="${outbox_role_and_password%%:*}"
  outbox_password="${outbox_role_and_password#*:}"
  docker exec -e "PGPASSWORD=${outbox_password}" "${test_name}" \
    psql -h 127.0.0.1 -U "${outbox_role}" -d topomare --set=ON_ERROR_STOP=1 \
      -c "BEGIN; INSERT INTO rockdev.outbox (topic, aggregate_id, payload) VALUES ('rockdev.role.fixture', gen_random_uuid(), '{}'::jsonb); ROLLBACK;" \
      >/dev/null
done
unset outbox_role_and_password outbox_role outbox_password

assert_mergin_update_denied() {
  local statement="$1"
  if docker exec -e "PGPASSWORD=${mergin_password}" "${test_name}" \
    psql -h 127.0.0.1 -U topomare_mergin_worker -d topomare \
      --set=ON_ERROR_STOP=1 -c "${statement}" >/dev/null 2>&1; then
    printf 'Mergin worker performed forbidden UPDATE: %s\n' "${statement}" >&2
    exit 1
  fi
}
for forbidden_update in \
  'UPDATE rockdev.mergin_projects SET enabled = enabled WHERE false' \
  'UPDATE rockdev.mergin_projects SET provider_namespace = provider_namespace WHERE false' \
  'UPDATE rockdev.mergin_projects SET project_path = project_path WHERE false' \
  'UPDATE rockdev.mergin_projects SET field_schema_version = field_schema_version WHERE false' \
  'UPDATE rockdev.mergin_projects SET updated_at = updated_at WHERE false' \
  'UPDATE rockdev.development_sites SET promotion_state = promotion_state WHERE false' \
  'UPDATE rockdev.development_sites SET aggregate_revision = aggregate_revision WHERE false' \
  'UPDATE rockdev.development_sites SET created_by = created_by WHERE false' \
  'UPDATE rockdev.development_sites SET source_feature_id = source_feature_id WHERE false' \
  'UPDATE rockdev.areas SET updated_at = updated_at WHERE false' \
  'UPDATE rockdev.areas SET source_feature_id = source_feature_id WHERE false' \
  'UPDATE rockdev.boulders SET updated_at = updated_at WHERE false' \
  'UPDATE rockdev.boulders SET created_by = created_by WHERE false' \
  'UPDATE rockdev.photo_submissions SET uploader_user_id = uploader_user_id WHERE false' \
  'UPDATE rockdev.intake_batches SET project_id = project_id WHERE false' \
  'UPDATE rockdev.mergin_poll_attempts SET worker_instance_id = worker_instance_id WHERE false'; do
  assert_mergin_update_denied "${forbidden_update}"
done
unset forbidden_update

actual="$(docker exec -e "PGPASSWORD=${owner_password}" "${test_name}" \
  psql -U topomare_owner -d topomare -At --set=ON_ERROR_STOP=1 -c "
    SELECT has_function_privilege('topomare_runtime', 'catalog.submit_sealed_rockdev_proposal(uuid,text)', 'EXECUTE'),
           NOT has_function_privilege('topomare_catalog_publisher', 'catalog.submit_sealed_rockdev_proposal(uuid,text)', 'EXECUTE'),
           NOT has_function_privilege('topomare_mergin_worker', 'catalog.submit_sealed_rockdev_proposal(uuid,text)', 'EXECUTE'),
           NOT has_function_privilege('public', 'catalog.submit_sealed_rockdev_proposal(uuid,text)', 'EXECUTE'),
           NOT EXISTS (
             SELECT 1
             FROM pg_class AS relation
             JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
             WHERE namespace.nspname = 'catalog'
               AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
               AND has_table_privilege(
                 'topomare_mergin_worker', relation.oid,
                 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'
               )
           ),
           NOT EXISTS (
             SELECT 1 FROM pg_roles
             WHERE rolcanlogin
               AND rolname NOT IN ('topomare_owner', 'topomare_runtime')
               AND has_function_privilege(oid, 'catalog.submit_sealed_rockdev_proposal(uuid,text)', 'EXECUTE')
           );
  ")"
[[ "${actual}" == 't|t|t|t|t|t' ]] || {
  printf 'sealed Catalog submission bridge is not exclusive: %s\n' "${actual}" >&2
  exit 1
}

actual="$(docker exec -e "PGPASSWORD=${owner_password}" "${test_name}" \
  psql -U topomare_owner -d topomare -At --set=ON_ERROR_STOP=1 -c "
    SELECT has_function_privilege('topomare_mergin_worker', 'iam.rockdev_mergin_intake_is_enabled()', 'EXECUTE'),
           NOT has_function_privilege('topomare_runtime', 'iam.rockdev_mergin_intake_is_enabled()', 'EXECUTE'),
           NOT has_function_privilege('topomare_catalog_publisher', 'iam.rockdev_mergin_intake_is_enabled()', 'EXECUTE'),
           NOT has_function_privilege('public', 'iam.rockdev_mergin_intake_is_enabled()', 'EXECUTE'),
           NOT EXISTS (
             SELECT 1 FROM pg_roles
             WHERE rolcanlogin
               AND rolname NOT IN ('topomare_owner', 'topomare_mergin_worker')
               AND has_function_privilege(oid, 'iam.rockdev_mergin_intake_is_enabled()', 'EXECUTE')
           );
  ")"
[[ "${actual}" == 't|t|t|t|t' ]] || {
  printf 'Mergin intake application lock is not exclusive: %s\n' "${actual}" >&2
  exit 1
}

actual="$(docker exec -e "PGPASSWORD=${owner_password}" "${test_name}" \
  psql -U topomare_owner -d topomare -At --set=ON_ERROR_STOP=1 -c "
    SELECT has_function_privilege('topomare_runtime', 'iam.has_effective_global_permission(uuid,text,text)', 'EXECUTE'),
           has_function_privilege('topomare_mergin_worker', 'iam.has_effective_global_permission(uuid,text,text)', 'EXECUTE'),
           NOT has_function_privilege('topomare_catalog_publisher', 'iam.has_effective_global_permission(uuid,text,text)', 'EXECUTE'),
           NOT has_function_privilege('public', 'iam.has_effective_global_permission(uuid,text,text)', 'EXECUTE'),
           NOT EXISTS (
             SELECT 1 FROM pg_roles
             WHERE rolcanlogin
               AND rolname NOT IN ('topomare_owner', 'topomare_runtime', 'topomare_mergin_worker')
               AND has_function_privilege(oid, 'iam.has_effective_global_permission(uuid,text,text)', 'EXECUTE')
           );
  ")"
[[ "${actual}" == 't|t|t|t|t' ]] || {
  printf 'Mergin author permission evaluator is not exclusive: %s\n' "${actual}" >&2
  exit 1
}

operator_ledger_authority="$(docker exec -e "PGPASSWORD=${owner_password}" "${test_name}" \
  psql -U topomare_owner -d topomare -At --set=ON_ERROR_STOP=1 -c "
    SELECT NOT EXISTS (
      SELECT 1
      FROM unnest(ARRAY[
        'topomare_runtime',
        'topomare_catalog_publisher',
        'topomare_mergin_worker'
      ]) AS service_role(role_name)
      CROSS JOIN unnest(ARRAY[
        'rockdev.mergin_provisioning_runs',
        'rockdev.mergin_provisioning_operations',
        'catalog.media_reconciliation_runs',
        'catalog.media_quarantine_events'
      ]) AS ledger(relation_name)
      WHERE has_table_privilege(
              service_role.role_name,
              ledger.relation_name,
              'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'
            )
         OR has_any_column_privilege(
              service_role.role_name,
              ledger.relation_name,
              'SELECT,INSERT,UPDATE,REFERENCES'
            )
    );
  ")"
[[ "${operator_ledger_authority}" == t ]] || {
  printf 'operator-only provisioning or media-reconciliation ledger is exposed to a runtime role\n' >&2
  exit 1
}
unset operator_ledger_authority

docker exec -e "PGPASSWORD=${owner_password}" "${test_name}" \
  psql -U topomare_owner -d topomare --set=ON_ERROR_STOP=1 \
  -c 'DROP TABLE rockdev.runtime_future_guard; DROP TABLE catalog.publisher_future_guard;' >/dev/null

if docker exec -e "PGPASSWORD=${runtime_password}" "${test_name}" \
  psql -U topomare_runtime -d topomare_keycloak --set=ON_ERROR_STOP=1 \
  -c 'SELECT 1' >/dev/null 2>&1; then
  echo 'runtime role connected to the Keycloak database' >&2
  exit 1
fi
if docker exec -e "PGPASSWORD=${catalog_password}" "${test_name}" \
  psql -U topomare_catalog_publisher -d topomare_keycloak --set=ON_ERROR_STOP=1 \
  -c 'SELECT 1' >/dev/null 2>&1; then
  echo 'Catalog publisher role connected to the Keycloak database' >&2
  exit 1
fi
if docker exec -e "PGPASSWORD=${mergin_password}" "${test_name}" \
  psql -U topomare_mergin_worker -d topomare_keycloak --set=ON_ERROR_STOP=1 \
  -c 'SELECT 1' >/dev/null 2>&1; then
  echo 'Mergin worker role connected to the Keycloak database' >&2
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
