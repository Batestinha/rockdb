\set ON_ERROR_STOP on

BEGIN;

UPDATE iam.applications SET enabled = true WHERE key = 'rockdev';

INSERT INTO iam.principals (id, kind)
VALUES ('a1000000-0000-4000-8000-000000000001', 'USER');
INSERT INTO iam.users (id, status, display_name)
VALUES (
  'a1000000-0000-4000-8000-000000000001',
  'ACTIVE',
  'Mergin native provenance test operator'
);
INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
SELECT
  'a1000000-0000-4000-8000-000000000001',
  role_row.id,
  'db-test-014',
  'a1000000-0000-4000-8000-000000000001'
FROM iam.roles AS role_row
WHERE role_row.application_key = 'rockdev' AND role_row.key = 'admin';

SELECT run_id AS native_mergin_run_id, operation_ids AS native_mergin_operation_ids
FROM pg_temp.prepare_mergin_provisioning_ledger_fixture(
  'mergin-native-test-provider',
  jsonb_build_object(
    'schemaVersion', 1,
    'providerNamespace', 'mergin-native-test-provider',
    'merginOrigin', 'https://mergin-test.example.com',
    'workspaceName', 'test',
    'accounts', jsonb_build_array(jsonb_build_object(
      'topomareUserId', 'a1000000-0000-4000-8000-000000000001'::uuid,
      'credentialSecretRef', 'secret://test-only/mergin/native-provenance-author',
      'state', 'active',
      'disableReason', NULL
    )),
    'projects', jsonb_build_array(jsonb_build_object(
      'localProjectId', 'native-provenance-test',
      'projectName', 'native-provenance',
      'fieldSchemaVersion', 'rockdev-qgis-v1',
      'state', 'active',
      'disableReason', NULL,
      'memberships', jsonb_build_array(jsonb_build_object(
        'topomareUserId', 'a1000000-0000-4000-8000-000000000001'::uuid,
        'role', 'writer',
        'state', 'active',
        'revokeReason', NULL
      ))
    ))
  ),
  'test',
  'https://mergin-test.example.com',
  false,
  'a1000000-0000-4000-8000-000000000001',
  jsonb_build_array(
    jsonb_build_object(
      'operationKey', 'account:create:a1000000-0000-4000-8000-000000000001',
      'operationType', 'ACCOUNT_CREATE',
      'intent', jsonb_build_object(
        'schemaVersion', 1,
        'providerNamespace', 'mergin-native-test-provider',
        'topomareUserId', 'a1000000-0000-4000-8000-000000000001'::uuid,
        'merginUsername', 'tm-a1000000000040008000000000000001',
        'email', 'tm-a1000000000040008000000000000001@example.com',
        'credentialSecretRef', 'secret://test-only/mergin/native-provenance-author',
        'desiredState', 'active',
        'compensationReason', 'database fixture provisioning interrupted'
      ),
      'outcome', 'APPLIED',
      'evidence', jsonb_build_object(
        'upstreamUserId', 141,
        'merginUsername', 'tm-a1000000000040008000000000000001',
        'email', 'tm-a1000000000040008000000000000001@example.com',
        'active', true,
        'isAdmin', false
      )
    ),
    jsonb_build_object(
      'operationKey', 'project:create:native-provenance-test',
      'operationType', 'PROJECT_CREATE',
      'intent', jsonb_build_object(
        'schemaVersion', 1,
        'providerNamespace', 'mergin-native-test-provider',
        'localProjectId', 'native-provenance-test',
        'projectPath', 'test/native-provenance',
        'fieldSchemaVersion', 'rockdev-qgis-v1',
        'creatorUpstreamUserId', 141,
        'desiredState', 'active',
        'compensationReason', 'database fixture provisioning interrupted'
      ),
      'outcome', 'APPLIED',
      'evidence', jsonb_build_object(
        'upstreamProjectId', 'a2000000-0000-4000-8000-000000000001'::uuid,
        'projectPath', 'test/native-provenance',
        'creatorUpstreamUserId', 141,
        'public', false,
        'version', 'v0',
        'fileCount', 0,
        'filesSha256', repeat('0', 64)
      )
    ),
    jsonb_build_object(
      'operationKey',
        'membership:grant:native-provenance-test:a1000000-0000-4000-8000-000000000001',
      'operationType', 'MEMBERSHIP_GRANT',
      'intent', jsonb_build_object(
        'schemaVersion', 1,
        'providerNamespace', 'mergin-native-test-provider',
        'localProjectId', 'native-provenance-test',
        'topomareUserId', 'a1000000-0000-4000-8000-000000000001'::uuid,
        'merginUsername', 'tm-a1000000000040008000000000000001',
        'role', 'writer',
        'compensationReason', 'database fixture provisioning interrupted',
        'retireAccountOnCompensation', true
      ),
      'outcome', 'APPLIED',
      'evidence', jsonb_build_object(
        'upstreamProjectId', 'a2000000-0000-4000-8000-000000000001'::uuid,
        'upstreamUserId', 141,
        'merginUsername', 'tm-a1000000000040008000000000000001',
        'role', 'writer',
        'present', true
      )
    )
  )
) \gset

SELECT rockdev.register_mergin_project(
  'native-provenance-test',
  'mergin-native-test-provider',
  'a2000000-0000-4000-8000-000000000001',
  'test/native-provenance',
  'rockdev-qgis-v1',
  'a1000000-0000-4000-8000-000000000001',
  (:'native_mergin_operation_ids'::jsonb
    ->> 'project:create:native-provenance-test')::bigint,
  false
);

SELECT rockdev.apply_mergin_account_projection(
  'a1000000-0000-4000-8000-000000000001',
  'mergin-native-test-provider',
  141,
  'secret://test-only/mergin/native-provenance-author',
  'a1000000-0000-4000-8000-000000000001',
  (:'native_mergin_operation_ids'::jsonb
    ->> 'account:create:a1000000-0000-4000-8000-000000000001')::bigint
);
SELECT rockdev.apply_mergin_project_membership(
  'native-provenance-test',
  'a1000000-0000-4000-8000-000000000001',
  141,
  'writer',
  'a1000000-0000-4000-8000-000000000001',
  (:'native_mergin_operation_ids'::jsonb ->>
    'membership:grant:native-provenance-test:a1000000-0000-4000-8000-000000000001')::bigint
);
SELECT rockdev.finalize_mergin_provisioning_run(
  :native_mergin_run_id,
  'a1000000-0000-4000-8000-000000000001'
);
SELECT rockdev.activate_mergin_project(
  'native-provenance-test',
  'a1000000-0000-4000-8000-000000000001'
);

INSERT INTO rockdev.intake_batches (
  id, project_id, project_version, field_schema_version, changeset_sha256,
  version_manifest_sha256, mergin_author, actor_user_id, payload, outcome,
  provenance_kind, change_count, applied_count, quarantined_count, finalized_at
) VALUES (
  'a3000000-0000-4000-8000-000000000000',
  'native-provenance-test', 0, 'rockdev-qgis-v1', repeat('0', 64),
  repeat('1', 64), 'unlinked-native-project-creator',
  'a1000000-0000-4000-8000-000000000001',
  jsonb_build_object(
    'schemaVersion', 1,
    'provenanceKind', 'MERGIN_NATIVE_EMPTY_V0',
    'providerNamespace', 'mergin-native-test-provider',
    'upstreamProjectId', 'a2000000-0000-4000-8000-000000000001',
    'projectPath', 'test/native-provenance',
    'projectVersion', 0,
    'versionManifestSha256', repeat('1', 64),
    'merginAuthor', 'unlinked-native-project-creator',
    'changes', '[]'::jsonb
  ),
  'APPLIED', 'MERGIN_NATIVE_EMPTY_V0', 0, 0, 0, clock_timestamp()
);

INSERT INTO rockdev.intake_batches (
  id, project_id, project_version, field_schema_version, changeset_sha256,
  version_manifest_sha256, source_geopackage_path, source_geopackage_size,
  source_geopackage_sha1, source_geopackage_sha256, source_change_kind,
  native_changeset_sha256, mergin_author, actor_user_id, payload, outcome,
  provenance_kind, change_count, applied_count, quarantined_count, finalized_at
) VALUES (
  'a3000000-0000-4000-8000-000000000001',
  'native-provenance-test', 1, 'rockdev-qgis-v1', repeat('2', 64),
  repeat('3', 64), 'rockdev.gpkg', 4096, repeat('4', 40), repeat('5', 64),
  'ADDED', NULL,
  rockdev.mergin_username_for_user('a1000000-0000-4000-8000-000000000001'),
  'a1000000-0000-4000-8000-000000000001',
  jsonb_build_object(
    'schemaVersion', 1,
    'provenanceKind', 'MERGIN_NATIVE_GPKG_V1',
    'providerNamespace', 'mergin-native-test-provider',
    'upstreamProjectId', 'a2000000-0000-4000-8000-000000000001',
    'projectPath', 'test/native-provenance',
    'projectVersion', 1,
    'versionManifestSha256', repeat('3', 64),
    'fieldSchemaVersion', 'rockdev-qgis-v1',
    'merginAuthor', rockdev.mergin_username_for_user('a1000000-0000-4000-8000-000000000001'),
    'sourceGeoPackagePath', 'rockdev.gpkg',
    'sourceGeoPackageSize', 4096,
    'sourceGeoPackageSha1', repeat('4', 40),
    'sourceGeoPackageSha256', repeat('5', 64),
    'sourceChangeKind', 'ADDED',
    'nativeChangesetSha256', NULL,
    'changes', '[]'::jsonb
  ),
  'APPLIED', 'MERGIN_NATIVE_GPKG_V1', 0, 0, 0, clock_timestamp()
);

DO $test$
DECLARE
  batch rockdev.intake_batches%ROWTYPE;
BEGIN
  SELECT * INTO STRICT batch
  FROM rockdev.intake_batches
  WHERE id = 'a3000000-0000-4000-8000-000000000001';

  IF batch.version_manifest_sha256 <> repeat('3', 64)
     OR batch.source_geopackage_path <> 'rockdev.gpkg'
     OR batch.source_geopackage_size <> 4096
     OR batch.source_geopackage_sha1 <> repeat('4', 40)
     OR batch.source_geopackage_sha256 <> repeat('5', 64)
     OR batch.source_change_kind <> 'ADDED'
     OR batch.native_changeset_sha256 IS NOT NULL THEN
    RAISE EXCEPTION 'native GeoPackage provenance was not normalized exactly';
  END IF;
END;
$test$;

DO $test$
BEGIN
  BEGIN
    INSERT INTO rockdev.intake_batches (
      id, project_id, project_version, field_schema_version, changeset_sha256,
      version_manifest_sha256, mergin_author, actor_user_id, payload, outcome,
      provenance_kind, change_count, applied_count, quarantined_count, finalized_at
    ) VALUES (
      'a3000000-0000-4000-8000-000000000002',
      'native-provenance-test', 2, 'rockdev-qgis-v1', repeat('6', 64),
      repeat('7', 64),
      rockdev.mergin_username_for_user('a1000000-0000-4000-8000-000000000001'),
      'a1000000-0000-4000-8000-000000000001',
      jsonb_build_object(
        'schemaVersion', 1,
        'provenanceKind', 'ROCKDEV_VERSION_COMPANION_V1',
        'providerNamespace', 'mergin-native-test-provider',
        'upstreamProjectId', 'a2000000-0000-4000-8000-000000000001',
        'projectPath', 'test/native-provenance',
        'projectVersion', 2,
        'versionManifestSha256', repeat('7', 64),
        'fieldSchemaVersion', 'rockdev-qgis-v1',
        'merginAuthor', rockdev.mergin_username_for_user('a1000000-0000-4000-8000-000000000001'),
        'changes', '[]'::jsonb
      ),
      'APPLIED', 'ROCKDEV_VERSION_COMPANION_V1', 0, 0, 0, clock_timestamp()
    );
    RAISE EXCEPTION 'expected legacy companion provenance rejection';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END;
$test$;

DO $test$
BEGIN
  BEGIN
    INSERT INTO rockdev.intake_batches (
      id, project_id, project_version, field_schema_version, changeset_sha256,
      version_manifest_sha256, source_geopackage_path, source_geopackage_size,
      source_geopackage_sha1, source_geopackage_sha256, source_change_kind,
      native_changeset_sha256, mergin_author, actor_user_id, payload, outcome,
      provenance_kind, change_count, applied_count, quarantined_count, finalized_at
    ) VALUES (
      'a3000000-0000-4000-8000-000000000003',
      'native-provenance-test', 2, 'rockdev-qgis-v1', repeat('8', 64),
      repeat('9', 64), 'rockdev.gpkg', 4097, repeat('a', 40), repeat('b', 64),
      'UPDATED', NULL,
      rockdev.mergin_username_for_user('a1000000-0000-4000-8000-000000000001'),
      'a1000000-0000-4000-8000-000000000001',
      jsonb_build_object(
        'schemaVersion', 1,
        'provenanceKind', 'MERGIN_NATIVE_GPKG_V1',
        'providerNamespace', 'mergin-native-test-provider',
        'upstreamProjectId', 'a2000000-0000-4000-8000-000000000001',
        'projectPath', 'test/native-provenance',
        'projectVersion', 2,
        'versionManifestSha256', repeat('9', 64),
        'fieldSchemaVersion', 'rockdev-qgis-v1',
        'merginAuthor', rockdev.mergin_username_for_user('a1000000-0000-4000-8000-000000000001'),
        'sourceGeoPackagePath', 'rockdev.gpkg',
        'sourceGeoPackageSize', 4097,
        'sourceGeoPackageSha1', repeat('a', 40),
        'sourceGeoPackageSha256', repeat('b', 64),
        'sourceChangeKind', 'UPDATED',
        'nativeChangesetSha256', NULL,
        'changes', '[]'::jsonb
      ),
      'APPLIED', 'MERGIN_NATIVE_GPKG_V1', 0, 0, 0, clock_timestamp()
    );
    RAISE EXCEPTION 'expected UPDATED provenance without GeoDiff rejection';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END;
$test$;

DO $test$
BEGIN
  BEGIN
    INSERT INTO rockdev.intake_batches (
      id, project_id, project_version, field_schema_version, changeset_sha256,
      version_manifest_sha256, source_geopackage_path, source_geopackage_size,
      source_geopackage_sha1, source_geopackage_sha256, source_change_kind,
      native_changeset_sha256, mergin_author, actor_user_id, payload, outcome,
      provenance_kind, change_count, applied_count, quarantined_count, finalized_at
    ) VALUES (
      'a3000000-0000-4000-8000-000000000004',
      'native-provenance-test', 2, 'rockdev-qgis-v1', repeat('c', 64),
      repeat('d', 64), 'rockdev.gpkg', 4096, repeat('4', 40), repeat('5', 64),
      'UNCHANGED', NULL,
      rockdev.mergin_username_for_user('a1000000-0000-4000-8000-000000000001'),
      'a1000000-0000-4000-8000-000000000001',
      jsonb_build_object(
        'schemaVersion', 1,
        'provenanceKind', 'MERGIN_NATIVE_GPKG_V1',
        'providerNamespace', 'mergin-native-test-provider',
        'upstreamProjectId', 'a2000000-0000-4000-8000-000000000001',
        'projectPath', 'test/native-provenance',
        'projectVersion', 2,
        'versionManifestSha256', repeat('d', 64),
        'fieldSchemaVersion', 'rockdev-qgis-v1',
        'merginAuthor', rockdev.mergin_username_for_user('a1000000-0000-4000-8000-000000000001'),
        'sourceGeoPackagePath', 'rockdev.gpkg',
        'sourceGeoPackageSize', 4096,
        'sourceGeoPackageSha1', repeat('4', 40),
        'sourceGeoPackageSha256', repeat('5', 64),
        'sourceChangeKind', 'UNCHANGED',
        'nativeChangesetSha256', NULL,
        'changes', jsonb_build_array(jsonb_build_object('unexpected', true))
      ),
      'APPLIED', 'MERGIN_NATIVE_GPKG_V1', 1, 0, 1, clock_timestamp()
    );
    RAISE EXCEPTION 'expected UNCHANGED provenance with semantic changes rejection';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END;
$test$;

INSERT INTO rockdev.intake_batches (
  id, project_id, project_version, field_schema_version, changeset_sha256,
  version_manifest_sha256, source_geopackage_path, source_geopackage_size,
  source_geopackage_sha1, source_geopackage_sha256, source_change_kind,
  native_changeset_sha256, mergin_author, actor_user_id, payload, outcome,
  provenance_kind, change_count, applied_count, quarantined_count, finalized_at
) VALUES (
  'a3000000-0000-4000-8000-000000000005',
  'native-provenance-test', 2, 'rockdev-qgis-v1', repeat('e', 64),
  repeat('f', 64), 'rockdev.gpkg', 4096, repeat('4', 40), repeat('5', 64),
  'UNCHANGED', NULL,
  rockdev.mergin_username_for_user('a1000000-0000-4000-8000-000000000001'),
  'a1000000-0000-4000-8000-000000000001',
  jsonb_build_object(
    'schemaVersion', 1,
    'provenanceKind', 'MERGIN_NATIVE_GPKG_V1',
    'providerNamespace', 'mergin-native-test-provider',
    'upstreamProjectId', 'a2000000-0000-4000-8000-000000000001',
    'projectPath', 'test/native-provenance',
    'projectVersion', 2,
    'versionManifestSha256', repeat('f', 64),
    'fieldSchemaVersion', 'rockdev-qgis-v1',
    'merginAuthor', rockdev.mergin_username_for_user('a1000000-0000-4000-8000-000000000001'),
    'sourceGeoPackagePath', 'rockdev.gpkg',
    'sourceGeoPackageSize', 4096,
    'sourceGeoPackageSha1', repeat('4', 40),
    'sourceGeoPackageSha256', repeat('5', 64),
    'sourceChangeKind', 'UNCHANGED',
    'nativeChangesetSha256', NULL,
    'changes', '[]'::jsonb
  ),
  'APPLIED', 'MERGIN_NATIVE_GPKG_V1', 0, 0, 0, clock_timestamp()
);

DO $test$
BEGIN
  BEGIN
    UPDATE rockdev.intake_batches
    SET source_geopackage_sha256 = repeat('0', 64)
    WHERE id = 'a3000000-0000-4000-8000-000000000005';
    RAISE EXCEPTION 'expected finalized native provenance immutability';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%finalized Mergin intake batches are immutable%' THEN
      RAISE;
    END IF;
  END;

  IF (
    SELECT last_reconciled_version
    FROM rockdev.mergin_projects
    WHERE id = 'native-provenance-test'
  ) <> 2 THEN
    RAISE EXCEPTION 'native no-op version did not advance the cursor';
  END IF;
END;
$test$;

ROLLBACK;
