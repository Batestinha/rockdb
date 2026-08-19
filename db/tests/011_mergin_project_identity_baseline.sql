\set ON_ERROR_STOP on

BEGIN;

DO $test$
DECLARE
  upstream_not_null boolean;
  registrar_not_null boolean;
  registration_audit_not_null boolean;
BEGIN
  SELECT attnotnull INTO upstream_not_null
  FROM pg_attribute
  WHERE attrelid = 'rockdev.mergin_projects'::regclass
    AND attname = 'upstream_project_id'
    AND NOT attisdropped;
  SELECT attnotnull INTO registrar_not_null
  FROM pg_attribute
  WHERE attrelid = 'rockdev.mergin_projects'::regclass
    AND attname = 'registrar_user_id'
    AND NOT attisdropped;
  SELECT attnotnull INTO registration_audit_not_null
  FROM pg_attribute
  WHERE attrelid = 'rockdev.mergin_projects'::regclass
    AND attname = 'registration_audit_event_id'
    AND NOT attisdropped;
  IF upstream_not_null IS DISTINCT FROM true
     OR registrar_not_null IS DISTINCT FROM true
     OR registration_audit_not_null IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Mergin upstream UUID, registrar, and registration audit must be NOT NULL';
  END IF;
END;
$test$;

UPDATE iam.applications SET enabled = true WHERE key = 'rockdev';

INSERT INTO iam.principals (id, kind)
VALUES
  ('91000000-0000-4000-8000-000000000001', 'USER'),
  ('91000000-0000-4000-8000-000000000002', 'USER'),
  ('91000000-0000-4000-8000-000000000003', 'USER');
INSERT INTO iam.users (id, status, display_name)
VALUES
  ('91000000-0000-4000-8000-000000000001', 'ACTIVE', 'Mergin baseline registrar'),
  ('91000000-0000-4000-8000-000000000002', 'ACTIVE', 'Denied Mergin registrar'),
  ('91000000-0000-4000-8000-000000000003', 'SUSPENDED', 'Suspended Mergin registrar');

INSERT INTO iam.role_grants (principal_id, role_id, effect, source, created_by)
SELECT principal.id, role_row.id, 'ALLOW', 'mergin-registration-policy-test',
       '91000000-0000-4000-8000-000000000001'
FROM (
  VALUES
    ('91000000-0000-4000-8000-000000000001'::uuid),
    ('91000000-0000-4000-8000-000000000002'::uuid),
    ('91000000-0000-4000-8000-000000000003'::uuid)
) AS principal(id)
CROSS JOIN iam.roles AS role_row
WHERE role_row.application_key = 'rockdev' AND role_row.key = 'admin';

INSERT INTO iam.permission_overrides (
  principal_id, application_key, permission_key, effect, source, created_by
) VALUES (
  '91000000-0000-4000-8000-000000000002',
  'rockdev', 'rockdev.admin', 'DENY', 'mergin-registration-policy-test',
  '91000000-0000-4000-8000-000000000001'
);

DO $test$
DECLARE
  audit_count_before bigint;
BEGIN
  SELECT count(*) INTO audit_count_before
  FROM audit.events
  WHERE action = 'rockdev.mergin.project.registered';

  BEGIN
    PERFORM rockdev.register_mergin_project(
      'mergin-denied-registration', 'mergin-baseline-test-provider',
      '92000000-0000-4000-8000-000000000010', 'test/denied',
      'rockdev-qgis-v1', '91000000-0000-4000-8000-000000000002', NULL, false
    );
    RAISE EXCEPTION 'expected explicit-deny Mergin registration rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected explicit-deny Mergin registration rejection'
       OR position('lacks effective rockdev.admin' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    PERFORM rockdev.register_mergin_project(
      'mergin-suspended-registration', 'mergin-baseline-test-provider',
      '92000000-0000-4000-8000-000000000011', 'test/suspended',
      'rockdev-qgis-v1', '91000000-0000-4000-8000-000000000003', NULL, false
    );
    RAISE EXCEPTION 'expected suspended Mergin registrar rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected suspended Mergin registrar rejection'
       OR position('must be an active Topomare user' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  IF EXISTS (
    SELECT 1 FROM rockdev.mergin_projects
    WHERE id IN ('mergin-denied-registration', 'mergin-suspended-registration')
  ) OR (
    SELECT count(*) FROM audit.events
    WHERE action = 'rockdev.mergin.project.registered'
  ) <> audit_count_before THEN
    RAISE EXCEPTION 'rejected Mergin registration left project or audit state behind';
  END IF;
END;
$test$;

SELECT rockdev.begin_mergin_provisioning_run(
  'mergin-baseline-test-provider',
  jsonb_build_object(
    'schemaVersion', 1,
    'providerNamespace', 'mergin-baseline-test-provider',
    'merginOrigin', 'https://mergin-baseline.example.com',
    'workspaceName', 'test',
    'accounts', jsonb_build_array(jsonb_build_object(
      'topomareUserId', '91000000-0000-4000-8000-000000000001'::uuid,
      'credentialSecretRef', 'secret://test-only/mergin/linked-native-author',
      'state', 'active',
      'disableReason', NULL
    )),
    'projects', jsonb_build_array(jsonb_build_object(
      'localProjectId', 'mergin-baseline-policy-test',
      'projectName', 'native-empty-v0',
      'fieldSchemaVersion', 'rockdev-qgis-v1',
      'state', 'active',
      'disableReason', NULL,
      'memberships', jsonb_build_array(jsonb_build_object(
        'topomareUserId', '91000000-0000-4000-8000-000000000001'::uuid,
        'role', 'writer',
        'state', 'active',
        'revokeReason', NULL
      ))
    ))
  ),
  'test',
  'https://mergin-baseline.example.com',
  3,
  false,
  '91000000-0000-4000-8000-000000000001'
) AS baseline_run_id \gset

SELECT rockdev.plan_mergin_provisioning_operation(
  :baseline_run_id,
  'account:create:91000000-0000-4000-8000-000000000001',
  'ACCOUNT_CREATE',
  jsonb_build_object(
    'schemaVersion', 1,
    'providerNamespace', 'mergin-baseline-test-provider',
    'topomareUserId', '91000000-0000-4000-8000-000000000001'::uuid,
    'merginUsername', rockdev.mergin_username_for_user(
      '91000000-0000-4000-8000-000000000001'
    ),
    'email', rockdev.mergin_username_for_user(
      '91000000-0000-4000-8000-000000000001'
    ) || '@example.com',
    'credentialSecretRef', 'secret://test-only/mergin/linked-native-author',
    'desiredState', 'active',
    'compensationReason', 'baseline account provisioning interrupted'
  ),
  '91000000-0000-4000-8000-000000000001'
) AS baseline_account_operation_id \gset

SELECT rockdev.plan_mergin_provisioning_operation(
  :baseline_run_id,
  'project:create:mergin-baseline-policy-test',
  'PROJECT_CREATE',
  jsonb_build_object(
    'schemaVersion', 1,
    'providerNamespace', 'mergin-baseline-test-provider',
    'localProjectId', 'mergin-baseline-policy-test',
    'projectPath', 'test/native-empty-v0',
    'fieldSchemaVersion', 'rockdev-qgis-v1',
    'creatorUpstreamUserId', 911,
    'desiredState', 'active',
    'compensationReason', 'baseline project provisioning interrupted'
  ),
  '91000000-0000-4000-8000-000000000001'
) AS baseline_project_operation_id \gset

SELECT rockdev.plan_mergin_provisioning_operation(
  :baseline_run_id,
  'membership:grant:mergin-baseline-policy-test:91000000-0000-4000-8000-000000000001',
  'MEMBERSHIP_GRANT',
  jsonb_build_object(
    'schemaVersion', 1,
    'providerNamespace', 'mergin-baseline-test-provider',
    'localProjectId', 'mergin-baseline-policy-test',
    'topomareUserId', '91000000-0000-4000-8000-000000000001'::uuid,
    'merginUsername', rockdev.mergin_username_for_user(
      '91000000-0000-4000-8000-000000000001'
    ),
    'role', 'writer',
    'compensationReason', 'baseline membership provisioning interrupted',
    'retireAccountOnCompensation', true
  ),
  '91000000-0000-4000-8000-000000000001'
) AS baseline_membership_operation_id \gset

SELECT rockdev.seal_mergin_provisioning_run(
  :baseline_run_id,
  '91000000-0000-4000-8000-000000000001'
);
SELECT rockdev.verify_mergin_provisioning_operation(
  :baseline_account_operation_id,
  'APPLIED',
  jsonb_build_object(
    'upstreamUserId', 911,
    'merginUsername', rockdev.mergin_username_for_user(
      '91000000-0000-4000-8000-000000000001'
    ),
    'email', rockdev.mergin_username_for_user(
      '91000000-0000-4000-8000-000000000001'
    ) || '@example.com',
    'active', true,
    'isAdmin', false
  ),
  '91000000-0000-4000-8000-000000000001'
);
SELECT rockdev.verify_mergin_provisioning_operation(
  :baseline_project_operation_id,
  'APPLIED',
  jsonb_build_object(
    'upstreamProjectId', '92000000-0000-4000-8000-000000000001'::uuid,
    'projectPath', 'test/native-empty-v0',
    'creatorUpstreamUserId', 911,
    'public', false,
    'version', 'v0',
    'fileCount', 0,
    'filesSha256', repeat('0', 64)
  ),
  '91000000-0000-4000-8000-000000000001'
);
SELECT rockdev.verify_mergin_provisioning_operation(
  :baseline_membership_operation_id,
  'APPLIED',
  jsonb_build_object(
    'upstreamProjectId', '92000000-0000-4000-8000-000000000001'::uuid,
    'upstreamUserId', 911,
    'merginUsername', rockdev.mergin_username_for_user(
      '91000000-0000-4000-8000-000000000001'
    ),
    'role', 'writer',
    'present', true
  ),
  '91000000-0000-4000-8000-000000000001'
);
SELECT rockdev.verify_mergin_provisioning_run(
  :baseline_run_id,
  '91000000-0000-4000-8000-000000000001'
);

SELECT rockdev.register_mergin_project(
  'mergin-baseline-policy-test',
  'mergin-baseline-test-provider',
  '92000000-0000-4000-8000-000000000001',
  'test/native-empty-v0',
  'rockdev-qgis-v1',
  '91000000-0000-4000-8000-000000000001',
  :baseline_project_operation_id,
  false
);
SELECT rockdev.register_mergin_project(
  'mergin-baseline-policy-test',
  'mergin-baseline-test-provider',
  '92000000-0000-4000-8000-000000000001',
  'test/native-empty-v0',
  'rockdev-qgis-v1',
  '91000000-0000-4000-8000-000000000001',
  :baseline_project_operation_id,
  false
);
SELECT rockdev.activate_mergin_project(
  'mergin-baseline-policy-test',
  '91000000-0000-4000-8000-000000000001'
);

-- Migration 025 adds deferred resource-to-operation closure checks to project
-- writes. Validate those completed registration events before independently
-- exercising the table's BEFORE TRUNCATE guard, then restore normal deferral.
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

DO $test$
BEGIN
  IF (
    SELECT count(*) FROM audit.events
    WHERE action = 'rockdev.mergin.project.registered'
      AND target_id = 'mergin-baseline-policy-test'
  ) <> 1 THEN
    RAISE EXCEPTION 'idempotent Mergin registration did not retain one audit';
  END IF;

  BEGIN
    UPDATE rockdev.mergin_projects
    SET id = 'mergin-renamed-policy-test'
    WHERE id = 'mergin-baseline-policy-test';
    RAISE EXCEPTION 'expected immutable local Mergin project ID rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected immutable local Mergin project ID rejection'
       OR position('immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    UPDATE rockdev.mergin_projects
    SET upstream_project_id = '92000000-0000-4000-8000-000000000002'
    WHERE id = 'mergin-baseline-policy-test';
    RAISE EXCEPTION 'expected immutable upstream Mergin UUID rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected immutable upstream Mergin UUID rejection'
       OR position('upstream project UUID' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    UPDATE rockdev.mergin_projects
    SET project_path = 'test/rebound-project'
    WHERE id = 'mergin-baseline-policy-test';
    RAISE EXCEPTION 'expected immutable Mergin project path rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected immutable Mergin project path rejection'
       OR position('path' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    DELETE FROM rockdev.mergin_projects WHERE id = 'mergin-baseline-policy-test';
    RAISE EXCEPTION 'expected registered Mergin project delete rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected registered Mergin project delete rejection'
       OR position('disable the registration' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    TRUNCATE rockdev.mergin_projects CASCADE;
    RAISE EXCEPTION 'expected registered Mergin project truncate rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected registered Mergin project truncate rejection'
       OR position('instead of truncating' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

DO $test$
BEGIN
  BEGIN
    INSERT INTO rockdev.intake_batches (
      id, project_id, project_version, field_schema_version, changeset_sha256,
      version_manifest_sha256,
      mergin_author, actor_user_id, payload, outcome, provenance_kind,
      change_count, applied_count, quarantined_count, finalized_at
    ) VALUES (
      '93000000-0000-4000-8000-000000000010',
      'mergin-baseline-policy-test', 0, 'rockdev-qgis-v1', repeat('0', 64),
      repeat('0', 64),
      'unlinked-upstream-creator', '91000000-0000-4000-8000-000000000001',
      jsonb_build_object(
        'schemaVersion', 1, 'providerNamespace', 'mergin-baseline-test-provider',
        'upstreamProjectId', '92000000-0000-4000-8000-000000000001',
        'projectPath', 'test/native-empty-v0', 'projectVersion', 0,
        'versionManifestSha256', repeat('0', 64),
        'merginAuthor', 'unlinked-upstream-creator', 'changes', '[]'::jsonb
      ),
      'APPLIED', 'MERGIN_NATIVE_EMPTY_V0', 0, 0, 0, clock_timestamp()
    );
    RAISE EXCEPTION 'expected missing provenanceKind rejection';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO rockdev.intake_batches (
      id, project_id, project_version, field_schema_version, changeset_sha256,
      version_manifest_sha256,
      mergin_author, actor_user_id, payload, outcome, provenance_kind,
      change_count, applied_count, quarantined_count, finalized_at
    ) VALUES (
      '93000000-0000-4000-8000-000000000011',
      'mergin-baseline-policy-test', 0, 'rockdev-qgis-v1', repeat('0', 64),
      repeat('0', 64),
      'unlinked-upstream-creator', '91000000-0000-4000-8000-000000000001',
      jsonb_build_object(
        'schemaVersion', 1, 'provenanceKind', 'MERGIN_NATIVE_EMPTY_V0',
        'providerNamespace', 'mergin-baseline-test-provider',
        'upstreamProjectId', '92000000-0000-4000-8000-000000000001',
        'projectPath', 'test/native-empty-v0', 'projectVersion', 0,
        'versionManifestSha256', repeat('0', 64),
        'merginAuthor', 'unlinked-upstream-creator',
        'changes', jsonb_build_array(jsonb_build_object('operation', 'DELETE'))
      ),
      'APPLIED', 'MERGIN_NATIVE_EMPTY_V0', 0, 0, 0, clock_timestamp()
    );
    RAISE EXCEPTION 'expected nonempty native v0 changes rejection';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO rockdev.intake_batches (
      id, project_id, project_version, field_schema_version, changeset_sha256,
      version_manifest_sha256,
      mergin_author, actor_user_id, payload, outcome, provenance_kind,
      change_count, applied_count, quarantined_count, finalized_at
    ) VALUES (
      '93000000-0000-4000-8000-000000000001',
      'mergin-baseline-policy-test', 0, 'rockdev-qgis-v1', repeat('1', 64),
      repeat('1', 64),
      'unlinked-upstream-creator', '91000000-0000-4000-8000-000000000002',
      jsonb_build_object(
        'schemaVersion', 1, 'provenanceKind', 'MERGIN_NATIVE_EMPTY_V0',
        'providerNamespace', 'mergin-baseline-test-provider',
        'upstreamProjectId', '92000000-0000-4000-8000-000000000001',
        'projectPath', 'test/native-empty-v0', 'projectVersion', 0,
        'versionManifestSha256', repeat('1', 64),
        'merginAuthor', 'unlinked-upstream-creator', 'changes', '[]'::jsonb
      ),
      'APPLIED', 'MERGIN_NATIVE_EMPTY_V0', 0, 0, 0, clock_timestamp()
    );
    RAISE EXCEPTION 'expected non-registrar baseline rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected non-registrar baseline rejection'
       OR position('must be the Topomare project registrar' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

INSERT INTO rockdev.intake_batches (
  id, project_id, project_version, field_schema_version, changeset_sha256,
  version_manifest_sha256,
  mergin_author, actor_user_id, payload, outcome, provenance_kind,
  change_count, applied_count, quarantined_count, finalized_at
) VALUES (
  '93000000-0000-4000-8000-000000000002',
  'mergin-baseline-policy-test', 0, 'rockdev-qgis-v1', repeat('2', 64),
  repeat('2', 64),
  'unlinked-upstream-creator', '91000000-0000-4000-8000-000000000001',
  jsonb_build_object(
    'schemaVersion', 1, 'provenanceKind', 'MERGIN_NATIVE_EMPTY_V0',
    'providerNamespace', 'mergin-baseline-test-provider',
    'upstreamProjectId', '92000000-0000-4000-8000-000000000001',
    'projectPath', 'test/native-empty-v0', 'projectVersion', 0,
    'versionManifestSha256', repeat('2', 64),
    'merginAuthor', 'unlinked-upstream-creator', 'changes', '[]'::jsonb
  ),
  'APPLIED', 'MERGIN_NATIVE_EMPTY_V0', 0, 0, 0, clock_timestamp()
);

SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

DO $test$
BEGIN
  IF (
    SELECT last_reconciled_version FROM rockdev.mergin_projects
    WHERE id = 'mergin-baseline-policy-test'
  ) <> 0 THEN
    RAISE EXCEPTION 'native empty v0 baseline did not advance the project cursor';
  END IF;

  BEGIN
    UPDATE rockdev.intake_batches SET actor_user_id = '91000000-0000-4000-8000-000000000002'
    WHERE id = '93000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'expected finalized intake provenance update rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected finalized intake provenance update rejection'
       OR position('finalized Mergin intake batches are immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    DELETE FROM rockdev.intake_batches
    WHERE id = '93000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'expected finalized intake delete rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected finalized intake delete rejection'
       OR position('cannot be deleted' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    TRUNCATE rockdev.intake_batches CASCADE;
    RAISE EXCEPTION 'expected finalized intake truncate rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected finalized intake truncate rejection'
       OR position('cannot be truncated' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

SELECT rockdev.apply_mergin_account_projection(
  '91000000-0000-4000-8000-000000000001',
  'mergin-baseline-test-provider',
  911,
  'secret://test-only/mergin/linked-native-author',
  '91000000-0000-4000-8000-000000000001',
  :baseline_account_operation_id
);
SELECT rockdev.apply_mergin_project_membership(
  'mergin-baseline-policy-test',
  '91000000-0000-4000-8000-000000000001',
  911,
  'writer',
  '91000000-0000-4000-8000-000000000001',
  :baseline_membership_operation_id
);
SELECT rockdev.finalize_mergin_provisioning_run(
  :baseline_run_id,
  '91000000-0000-4000-8000-000000000001'
);
INSERT INTO rockdev.intake_batches (
  id, project_id, project_version, field_schema_version, changeset_sha256,
  version_manifest_sha256, source_geopackage_path, source_geopackage_size,
  source_geopackage_sha1, source_geopackage_sha256, source_change_kind,
  native_changeset_sha256,
  mergin_author, actor_user_id, payload, outcome, provenance_kind,
  change_count, applied_count, quarantined_count, finalized_at
) VALUES (
  '93000000-0000-4000-8000-000000000004',
  'mergin-baseline-policy-test', 1, 'rockdev-qgis-v1', repeat('4', 64),
  repeat('4', 64), 'rockdev.gpkg', 2048,
  repeat('4', 40), repeat('5', 64), 'ADDED', NULL,
  rockdev.mergin_username_for_user('91000000-0000-4000-8000-000000000001'),
  '91000000-0000-4000-8000-000000000001',
  jsonb_build_object(
    'schemaVersion', 1, 'provenanceKind', 'MERGIN_NATIVE_GPKG_V1',
    'providerNamespace', 'mergin-baseline-test-provider',
    'upstreamProjectId', '92000000-0000-4000-8000-000000000001',
    'projectPath', 'test/native-empty-v0', 'projectVersion', 1,
    'versionManifestSha256', repeat('4', 64),
    'fieldSchemaVersion', 'rockdev-qgis-v1',
    'sourceGeoPackagePath', 'rockdev.gpkg',
    'sourceGeoPackageSize', 2048,
    'sourceGeoPackageSha1', repeat('4', 40),
    'sourceGeoPackageSha256', repeat('5', 64),
    'sourceChangeKind', 'ADDED',
    'nativeChangesetSha256', NULL,
    'merginAuthor', rockdev.mergin_username_for_user('91000000-0000-4000-8000-000000000001'),
    'changes', '[]'::jsonb
  ),
  'APPLIED', 'MERGIN_NATIVE_GPKG_V1', 0, 0, 0, clock_timestamp()
);

DO $test$
BEGIN
  IF (
    SELECT last_reconciled_version FROM rockdev.mergin_projects
    WHERE id = 'mergin-baseline-policy-test'
  ) <> 1 THEN
    RAISE EXCEPTION 'strict native GeoPackage v1 did not advance the project cursor';
  END IF;
END;
$test$;

ROLLBACK;
