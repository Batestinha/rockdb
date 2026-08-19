\set ON_ERROR_STOP on

BEGIN;

UPDATE iam.applications SET enabled = true WHERE key = 'rockdev';

INSERT INTO iam.principals (id, kind) VALUES
  ('95000000-0000-4000-8000-000000000001', 'USER'),
  ('95000000-0000-4000-8000-000000000002', 'USER'),
  ('95000000-0000-4000-8000-000000000003', 'USER'),
  ('95000000-0000-4000-8000-000000000004', 'USER');
INSERT INTO iam.users (id, status, display_name) VALUES
  ('95000000-0000-4000-8000-000000000001', 'ACTIVE', 'Mergin provisioning administrator'),
  ('95000000-0000-4000-8000-000000000002', 'ACTIVE', 'Mergin field account'),
  ('95000000-0000-4000-8000-000000000003', 'ACTIVE', 'Mergin non-administrator'),
  ('95000000-0000-4000-8000-000000000004', 'ACTIVE', 'Mergin successor administrator');

INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
SELECT
  '95000000-0000-4000-8000-000000000001', role_row.id,
  'mergin-provisioning-boundary-test',
  '95000000-0000-4000-8000-000000000001'
FROM iam.roles AS role_row
WHERE role_row.application_key = 'rockdev' AND role_row.key = 'admin';

INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
SELECT
  '95000000-0000-4000-8000-000000000004', role_row.id,
  'mergin-provisioning-boundary-successor-test',
  '95000000-0000-4000-8000-000000000001'
FROM iam.roles AS role_row
WHERE role_row.application_key = 'rockdev' AND role_row.key = 'admin';

INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
SELECT
  '95000000-0000-4000-8000-000000000002', role_row.id,
  'mergin-provisioning-boundary-test',
  '95000000-0000-4000-8000-000000000001'
FROM iam.roles AS role_row
WHERE role_row.application_key = 'rockdev' AND role_row.key = 'viewer';

DO $test$
DECLARE
  deny_override_id uuid;
BEGIN
  PERFORM rockdev.require_mergin_account_access(
    '95000000-0000-4000-8000-000000000002'
  );
  BEGIN
    PERFORM rockdev.require_mergin_account_access(
      '95000000-0000-4000-8000-000000000003'
    );
    RAISE EXCEPTION 'ungranted Topomare user received Mergin account access';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'ungranted Topomare user received Mergin account access'
       OR position('requires effective Rockdev launch and view' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  INSERT INTO iam.permission_overrides (
    principal_id, application_key, permission_key, effect, source, created_by
  ) VALUES (
    '95000000-0000-4000-8000-000000000002',
    'rockdev', 'rockdev.view', 'DENY', 'mergin-provisioning-boundary-test',
    '95000000-0000-4000-8000-000000000001'
  ) RETURNING id INTO deny_override_id;
  BEGIN
    PERFORM rockdev.require_mergin_account_access(
      '95000000-0000-4000-8000-000000000002'
    );
    RAISE EXCEPTION 'deny-wins Topomare user received Mergin account access';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'deny-wins Topomare user received Mergin account access'
       OR position('requires effective Rockdev launch and view' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
  DELETE FROM iam.permission_overrides WHERE id = deny_override_id;

  BEGIN
    PERFORM rockdev.validate_mergin_provisioning_manifest(
      jsonb_build_object(
        'schemaVersion', 1,
        'providerNamespace', 'mergin-secret-rejection-test',
        'merginOrigin', 'https://mergin-test.example.com',
        'workspaceName', 'field',
        'accounts', jsonb_build_array(jsonb_build_object(
          'topomareUserId', '95000000-0000-4000-8000-000000000002'::uuid,
          'credentialSecretRef', 'this-is-a-raw-password-looking-value-1234567890',
          'state', 'active',
          'disableReason', NULL
        )),
        'projects', '[]'::jsonb
      ),
      'mergin-secret-rejection-test',
      'field',
      'https://mergin-test.example.com'
    );
    RAISE EXCEPTION 'raw credential material was accepted as a secret reference';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'raw credential material was accepted as a secret reference'
       OR position('account declaration is invalid' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    PERFORM rockdev.validate_mergin_provisioning_manifest(
      jsonb_build_object(
        'schemaVersion', 1,
        'providerNamespace', 'mergin-null-rejection-test',
        'merginOrigin', 'https://mergin-test.example.com',
        'workspaceName', 'field',
        'accounts', jsonb_build_array(jsonb_build_object(
          'topomareUserId', '95000000-0000-4000-8000-000000000002'::uuid,
          'credentialSecretRef', 'secret://test-only/mergin/null-rejection',
          'state', NULL,
          'disableReason', NULL
        )),
        'projects', '[]'::jsonb
      ),
      'mergin-null-rejection-test',
      'field',
      'https://mergin-test.example.com'
    );
    RAISE EXCEPTION 'JSON null bypassed the strict Mergin manifest schema';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'JSON null bypassed the strict Mergin manifest schema'
       OR position('account declaration is invalid' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    PERFORM rockdev.validate_mergin_provisioning_operation_intent(
      'ACCOUNT_CREATE',
      jsonb_build_object(
        'schemaVersion', 1,
        'providerNamespace', 'mergin-null-rejection-test',
        'topomareUserId', '95000000-0000-4000-8000-000000000002'::uuid,
        'merginUsername', 'tm-95000000000040008000000000000002',
        'email', 'tm-95000000000040008000000000000002@example.com',
        'credentialSecretRef', 'secret://test-only/mergin/null-rejection',
        'desiredState', 'active',
        'compensationReason', NULL
      ),
      'mergin-null-rejection-test'
    );
    RAISE EXCEPTION 'JSON null bypassed the strict Mergin operation schema';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'JSON null bypassed the strict Mergin operation schema'
       OR position('account-create intent is invalid' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    PERFORM rockdev.validate_mergin_provisioning_operation_evidence(
      'ACCOUNT_CREATE',
      'APPLIED',
      jsonb_build_object(
        'upstreamUserId', NULL,
        'merginUsername', 'tm-95000000000040008000000000000002',
        'email', 'tm-95000000000040008000000000000002@example.com',
        'active', true,
        'isAdmin', false
      )
    );
    RAISE EXCEPTION 'JSON null bypassed the strict Mergin CE evidence schema';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'JSON null bypassed the strict Mergin CE evidence schema'
       OR position('account verification evidence is invalid' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

DO $test$
DECLARE
  guard_manifest jsonb := jsonb_build_object(
    'schemaVersion', 1,
    'providerNamespace', 'mergin-ledger-guard-test',
    'merginOrigin', 'https://mergin-test.example.com',
    'workspaceName', 'field',
    'accounts', '[]'::jsonb,
    'projects', jsonb_build_array(jsonb_build_object(
      'localProjectId', 'ledger-guard-project',
      'projectName', 'ledger-guard-project',
      'fieldSchemaVersion', 'rockdev-field-v1',
      'state', 'active',
      'disableReason', NULL,
      'memberships', '[]'::jsonb
    ))
  );
  guard_run_id bigint;
  guard_operation_id bigint;
  forged_event_id bigint;
BEGIN
  guard_run_id := rockdev.begin_mergin_provisioning_run(
    'mergin-ledger-guard-test', guard_manifest, 'field',
    'https://mergin-test.example.com', 1, false,
    '95000000-0000-4000-8000-000000000001'
  );

  BEGIN
    PERFORM rockdev.seal_mergin_provisioning_run(
      guard_run_id, '95000000-0000-4000-8000-000000000001'
    );
    RAISE EXCEPTION 'incomplete Mergin operation set was sealed';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'incomplete Mergin operation set was sealed'
       OR position('lacks its complete operation count' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    INSERT INTO audit.events (
      actor_user_id, action, target_type, target_id, detail
    ) VALUES (
      '95000000-0000-4000-8000-000000000001',
      'rockdev.mergin.provisioning_run.sealed',
      'rockdev.mergin_provisioning_run',
      guard_run_id::text,
      jsonb_build_object(
        'providerNamespace', 'mergin-ledger-guard-test',
        'manifestSha256', catalog.canonical_json_sha256(guard_manifest),
        'operationCount', 1
      )
    ) RETURNING id INTO forged_event_id;
    UPDATE rockdev.mergin_provisioning_runs
    SET status = 'SEALED',
        sealed_at = clock_timestamp(),
        sealed_by_user_id = '95000000-0000-4000-8000-000000000001',
        sealed_audit_event_id = forged_event_id
    WHERE id = guard_run_id;
    RAISE EXCEPTION 'direct DML sealed an incomplete Mergin run';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'direct DML sealed an incomplete Mergin run'
       OR position('lacks its complete operation count' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  guard_operation_id := rockdev.plan_mergin_provisioning_operation(
    guard_run_id,
    'project:create:ledger-guard-project',
    'PROJECT_CREATE',
    jsonb_build_object(
      'schemaVersion', 1,
      'providerNamespace', 'mergin-ledger-guard-test',
      'localProjectId', 'ledger-guard-project',
      'projectPath', 'field/ledger-guard-project',
      'fieldSchemaVersion', 'rockdev-field-v1',
      'creatorUpstreamUserId', 7,
      'desiredState', 'active',
      'compensationReason', 'ledger guard fixture interrupted'
    ),
    '95000000-0000-4000-8000-000000000001'
  );

  BEGIN
    INSERT INTO audit.events (
      actor_user_id, action, target_type, target_id, detail
    ) VALUES (
      '95000000-0000-4000-8000-000000000001',
      'rockdev.mergin.provisioning_operation.ce_verified',
      'rockdev.mergin_provisioning_operation',
      guard_operation_id::text,
      jsonb_build_object(
        'runId', guard_run_id,
        'operationKey', 'project:create:ledger-guard-project',
        'operationType', 'PROJECT_CREATE',
        'outcome', 'COMPENSATED',
        'ceEvidence', '{"present":false}'::jsonb
      )
    ) RETURNING id INTO forged_event_id;
    UPDATE rockdev.mergin_provisioning_operations
    SET status = 'CE_VERIFIED',
        outcome = 'COMPENSATED',
        ce_evidence = '{"present":false}'::jsonb,
        ce_verified_at = clock_timestamp(),
        ce_verified_by_user_id = '95000000-0000-4000-8000-000000000001',
        ce_verified_audit_event_id = forged_event_id
    WHERE id = guard_operation_id;
    RAISE EXCEPTION 'direct DML verified an operation before its run was sealed';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'direct DML verified an operation before its run was sealed'
       OR position('lacks exact CE evidence' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  PERFORM rockdev.seal_mergin_provisioning_run(
    guard_run_id, '95000000-0000-4000-8000-000000000001'
  );
  BEGIN
    PERFORM rockdev.verify_mergin_provisioning_run(
      guard_run_id, '95000000-0000-4000-8000-000000000001'
    );
    RAISE EXCEPTION 'Mergin run verified before every operation';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Mergin run verified before every operation'
       OR position('lacks its complete CE_VERIFIED operation set' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
  PERFORM rockdev.verify_mergin_provisioning_operation(
    guard_operation_id,
    'COMPENSATED',
    '{"present":false}'::jsonb,
    '95000000-0000-4000-8000-000000000001'
  );
  PERFORM rockdev.verify_mergin_provisioning_run(
    guard_run_id, '95000000-0000-4000-8000-000000000001'
  );
  BEGIN
    INSERT INTO audit.events (
      actor_user_id, action, target_type, target_id, detail
    ) VALUES (
      '95000000-0000-4000-8000-000000000001',
      'rockdev.mergin.provisioning_operation.compensated',
      'rockdev.unrelated_target',
      'unrelated',
      jsonb_build_object(
        'providerNamespace', 'mergin-ledger-guard-test',
        'provisioningOperationId', guard_operation_id
      )
    ) RETURNING id INTO forged_event_id;
    PERFORM rockdev.finalize_mergin_provisioning_operation(
      guard_operation_id,
      forged_event_id,
      '95000000-0000-4000-8000-000000000001'
    );
    RAISE EXCEPTION 'forged generic compensation audit finalized an operation';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'forged generic compensation audit finalized an operation'
       OR position('generic Mergin compensation audit is not exactly bound' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
  PERFORM rockdev.finalize_compensated_mergin_provisioning_operation(
    guard_operation_id, '95000000-0000-4000-8000-000000000001'
  );
  PERFORM rockdev.finalize_mergin_provisioning_run(
    guard_run_id, '95000000-0000-4000-8000-000000000001'
  );
END;
$test$;

DO $test$
BEGIN
  BEGIN
    PERFORM rockdev.register_mergin_project(
      'mergin-unsafe-enabled-test',
      'mergin-provisioning-test-provider',
      '96000000-0000-4000-8000-000000000099',
      'field/unsafe-enabled-test',
      'rockdev-field-v1',
      '95000000-0000-4000-8000-000000000001',
      NULL,
      true
    );
    RAISE EXCEPTION 'Mergin project registration bypassed audited activation';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Mergin project registration bypassed audited activation'
       OR position('must be registered disabled' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
  IF EXISTS (
    SELECT 1 FROM rockdev.mergin_projects
    WHERE id = 'mergin-unsafe-enabled-test'
  ) OR EXISTS (
    SELECT 1 FROM audit.events
    WHERE action = 'rockdev.mergin.project.registered'
      AND target_id = 'mergin-unsafe-enabled-test'
  ) THEN
    RAISE EXCEPTION 'rejected immediate enablement retained project or audit state';
  END IF;
END;
$test$;

DO $test$
DECLARE
  forged_event_id bigint;
BEGIN
  BEGIN
    INSERT INTO audit.events (
      actor_user_id, action, target_type, target_id, detail
    ) VALUES (
      '95000000-0000-4000-8000-000000000001',
      'rockdev.mergin.project.registered',
      'rockdev.mergin_project',
      'mergin-forged-active-test',
      jsonb_build_object(
        'providerNamespace', 'mergin-provisioning-test-provider',
        'upstreamProjectId', '96000000-0000-4000-8000-000000000097'::uuid,
        'projectPath', 'field/forged-active-test',
        'fieldSchemaVersion', 'rockdev-field-v1',
        'enabled', true
      )
    ) RETURNING id INTO forged_event_id;
    INSERT INTO rockdev.mergin_projects (
      id, provider_namespace, upstream_project_id, registrar_user_id,
      registration_audit_event_id, project_path, field_schema_version,
      enabled, activated_at, activated_by_user_id, activation_audit_event_id
    ) VALUES (
      'mergin-forged-active-test', 'mergin-provisioning-test-provider',
      '96000000-0000-4000-8000-000000000097',
      '95000000-0000-4000-8000-000000000001', forged_event_id,
      'field/forged-active-test', 'rockdev-field-v1', true,
      clock_timestamp(), '95000000-0000-4000-8000-000000000001', forged_event_id
    );
    RAISE EXCEPTION 'direct insert forged Mergin project activation evidence';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'direct insert forged Mergin project activation evidence'
       OR position('require a sealed registration operation' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    INSERT INTO audit.events (
      actor_user_id, action, target_type, target_id, detail
    ) VALUES (
      '95000000-0000-4000-8000-000000000001',
      'rockdev.mergin.project.registered',
      'rockdev.mergin_project',
      'mergin-forged-disabled-test',
      jsonb_build_object(
        'providerNamespace', 'mergin-provisioning-test-provider',
        'upstreamProjectId', '96000000-0000-4000-8000-000000000098'::uuid,
        'projectPath', 'field/forged-disabled-test',
        'fieldSchemaVersion', 'rockdev-field-v1',
        'enabled', false
      )
    ) RETURNING id INTO forged_event_id;
    INSERT INTO rockdev.mergin_projects (
      id, provider_namespace, upstream_project_id, registrar_user_id,
      registration_audit_event_id, project_path, field_schema_version,
      enabled, disabled_at, disabled_by_user_id, disable_reason,
      disable_audit_event_id
    ) VALUES (
      'mergin-forged-disabled-test', 'mergin-provisioning-test-provider',
      '96000000-0000-4000-8000-000000000098',
      '95000000-0000-4000-8000-000000000001', forged_event_id,
      'field/forged-disabled-test', 'rockdev-field-v1', false,
      clock_timestamp(), '95000000-0000-4000-8000-000000000001',
      'forged initial disablement', forged_event_id
    );
    RAISE EXCEPTION 'direct insert forged Mergin project disablement evidence';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'direct insert forged Mergin project disablement evidence'
       OR position('require a sealed registration operation' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  IF EXISTS (
    SELECT 1 FROM rockdev.mergin_projects
    WHERE id IN ('mergin-forged-active-test', 'mergin-forged-disabled-test')
  ) OR EXISTS (
    SELECT 1 FROM audit.events
    WHERE target_id IN ('mergin-forged-active-test', 'mergin-forged-disabled-test')
  ) THEN
    RAISE EXCEPTION 'rejected forged Mergin lifecycle retained database evidence';
  END IF;
END;
$test$;

DO $test$
DECLARE
  forged_event_id bigint;
BEGIN
  BEGIN
    INSERT INTO audit.events (
      actor_user_id, action, target_type, target_id, detail
    ) VALUES (
      '95000000-0000-4000-8000-000000000001',
      'rockdev.mergin.project.registered',
      'rockdev.mergin_project',
      'mergin-ledger-bypass-test',
      jsonb_build_object(
        'providerNamespace', 'mergin-provisioning-test-provider',
        'upstreamProjectId', '96000000-0000-4000-8000-000000000096'::uuid,
        'projectPath', 'field/ledger-bypass-test',
        'fieldSchemaVersion', 'rockdev-field-v1',
        'enabled', false
      )
    ) RETURNING id INTO forged_event_id;
    INSERT INTO rockdev.mergin_projects (
      id, provider_namespace, upstream_project_id, registrar_user_id,
      registration_audit_event_id, registration_operation_id,
      project_path, field_schema_version, enabled
    ) VALUES (
      'mergin-ledger-bypass-test', 'mergin-provisioning-test-provider',
      '96000000-0000-4000-8000-000000000096',
      '95000000-0000-4000-8000-000000000001', forged_event_id, NULL,
      'field/ledger-bypass-test', 'rockdev-field-v1', false
    );
    RAISE EXCEPTION 'ordinary audit bypassed the Mergin operation ledger';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'ordinary audit bypassed the Mergin operation ledger'
       OR position('sealed registration operation' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
  IF EXISTS (
    SELECT 1 FROM rockdev.mergin_projects WHERE id = 'mergin-ledger-bypass-test'
  ) OR EXISTS (
    SELECT 1 FROM audit.events WHERE target_id = 'mergin-ledger-bypass-test'
  ) THEN
    RAISE EXCEPTION 'rejected ledger bypass retained project or audit state';
  END IF;
END;
$test$;

SELECT rockdev.begin_mergin_provisioning_run(
  'mergin-provisioning-test-provider',
  jsonb_build_object(
    'schemaVersion', 1,
    'providerNamespace', 'mergin-provisioning-test-provider',
    'merginOrigin', 'https://mergin-test.example.com',
    'workspaceName', 'field',
    'accounts', '[]'::jsonb,
    'projects', jsonb_build_array(jsonb_build_object(
      'localProjectId', 'mergin-provisioning-test',
      'projectName', 'provisioning-test',
      'fieldSchemaVersion', 'rockdev-field-v1',
      'state', 'active',
      'disableReason', NULL,
      'memberships', '[]'::jsonb
    ))
  ),
  'field',
  'https://mergin-test.example.com',
  1,
  false,
  '95000000-0000-4000-8000-000000000001'
) AS project_run_id \gset

SELECT rockdev.plan_mergin_provisioning_operation(
  :project_run_id,
  'project:create:mergin-provisioning-test',
  'PROJECT_CREATE',
  jsonb_build_object(
    'schemaVersion', 1,
    'providerNamespace', 'mergin-provisioning-test-provider',
    'localProjectId', 'mergin-provisioning-test',
    'projectPath', 'field/provisioning-test',
    'fieldSchemaVersion', 'rockdev-field-v1',
    'creatorUpstreamUserId', 7,
    'desiredState', 'active',
    'compensationReason', 'project provisioning interrupted'
  ),
  '95000000-0000-4000-8000-000000000001'
) AS project_operation_id \gset

SELECT rockdev.seal_mergin_provisioning_run(
  :project_run_id,
  '95000000-0000-4000-8000-000000000001'
);
SELECT rockdev.verify_mergin_provisioning_operation(
  :project_operation_id,
  'APPLIED',
  jsonb_build_object(
    'upstreamProjectId', '96000000-0000-4000-8000-000000000001'::uuid,
    'projectPath', 'field/provisioning-test',
    'creatorUpstreamUserId', 7,
    'public', false,
    'version', 'v0',
    'fileCount', 0,
    'filesSha256', repeat('0', 64)
  ),
  '95000000-0000-4000-8000-000000000001'
);
SELECT rockdev.verify_mergin_provisioning_run(
  :project_run_id,
  '95000000-0000-4000-8000-000000000001'
);

DO $test$
DECLARE
  forged_run_event_id bigint;
  target_run_id bigint;
BEGIN
  SELECT run_id INTO target_run_id
  FROM rockdev.mergin_provisioning_operations
  WHERE operation_key = 'project:create:mergin-provisioning-test';
  BEGIN
    INSERT INTO audit.events (
      actor_user_id, action, target_type, target_id, detail
    ) VALUES (
      '95000000-0000-4000-8000-000000000001',
      'rockdev.mergin.provisioning_run.db_finalized',
      'rockdev.mergin_provisioning_run',
      target_run_id::text,
      jsonb_build_object(
        'providerNamespace', 'mergin-provisioning-test-provider',
        'manifestSha256', (
          SELECT manifest_sha256 FROM rockdev.mergin_provisioning_runs
          WHERE id = target_run_id
        ),
        'operationCount', 1,
        'outcome', 'APPLIED'
      )
    ) RETURNING id INTO forged_run_event_id;
    UPDATE rockdev.mergin_provisioning_runs
    SET status = 'DB_FINALIZED',
        outcome = 'APPLIED',
        db_finalized_at = clock_timestamp(),
        db_finalized_by_user_id = '95000000-0000-4000-8000-000000000001',
        db_finalized_audit_event_id = forged_run_event_id
    WHERE id = target_run_id;
    RAISE EXCEPTION 'direct DML finalized a run with CE-verified children';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'direct DML finalized a run with CE-verified children'
       OR position('lacks its complete DB_FINALIZED operation set' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
  IF (SELECT status FROM rockdev.mergin_provisioning_runs WHERE id = target_run_id)
       <> 'CE_VERIFIED' THEN
    RAISE EXCEPTION 'rejected direct run finalization changed ledger state';
  END IF;
END;
$test$;

DO $test$
DECLARE
  forged_resource_event_id bigint;
  target_operation_id bigint;
BEGIN
  SELECT id INTO target_operation_id
  FROM rockdev.mergin_provisioning_operations
  WHERE operation_key = 'project:create:mergin-provisioning-test';
  BEGIN
    INSERT INTO audit.events (
      actor_user_id, action, target_type, target_id, detail
    ) VALUES (
      '95000000-0000-4000-8000-000000000001',
      'rockdev.mergin.project.registered',
      'rockdev.mergin_project',
      'mergin-provisioning-test',
      jsonb_build_object(
        'providerNamespace', 'mergin-provisioning-test-provider',
        'upstreamProjectId', '96000000-0000-4000-8000-000000000001'::uuid,
        'projectPath', 'field/provisioning-test',
        'fieldSchemaVersion', 'rockdev-field-v1',
        'enabled', false,
        'provisioningOperationId', target_operation_id
      )
    ) RETURNING id INTO forged_resource_event_id;
    INSERT INTO rockdev.mergin_projects (
      id, provider_namespace, upstream_project_id, registrar_user_id,
      registration_audit_event_id, registration_operation_id,
      project_path, field_schema_version, enabled
    ) VALUES (
      'mergin-provisioning-test', 'mergin-provisioning-test-provider',
      '96000000-0000-4000-8000-000000000001',
      '95000000-0000-4000-8000-000000000001', forged_resource_event_id,
      target_operation_id, 'field/provisioning-test', 'rockdev-field-v1', false
    );
    SET CONSTRAINTS rockdev.rockdev_mergin_project_registration_operation_closure IMMEDIATE;
    RAISE EXCEPTION 'resource row committed before its operation was DB-finalized';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'resource row committed before its operation was DB-finalized'
       OR position('cannot commit before its exact operation is DB-finalized' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
  IF EXISTS (
    SELECT 1 FROM rockdev.mergin_projects WHERE id = 'mergin-provisioning-test'
  ) THEN
    RAISE EXCEPTION 'rejected resource-to-ledger split retained a project row';
  END IF;
END;
$test$;

SELECT rockdev.register_mergin_project(
  'mergin-provisioning-test',
  'mergin-provisioning-test-provider',
  '96000000-0000-4000-8000-000000000001',
  'field/provisioning-test',
  'rockdev-field-v1',
  '95000000-0000-4000-8000-000000000001',
  :project_operation_id,
  false
);
SELECT rockdev.finalize_mergin_provisioning_run(
  :project_run_id,
  '95000000-0000-4000-8000-000000000001'
);

DO $test$
BEGIN
  BEGIN
    PERFORM rockdev.register_mergin_project(
      'mergin-provisioning-test',
      'mergin-provisioning-test-provider',
      '96000000-0000-4000-8000-000000000001',
      'field/provisioning-test',
      'rockdev-field-v1',
      '95000000-0000-4000-8000-000000000001',
      (SELECT id FROM rockdev.mergin_provisioning_operations
       WHERE operation_key = 'project:create:mergin-provisioning-test'),
      true
    );
    RAISE EXCEPTION 'existing project accepted immediate enablement';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'existing project accepted immediate enablement'
       OR position('must be registered disabled' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

DO $test$
DECLARE
  forged_disable_event_id bigint;
BEGIN
  BEGIN
    INSERT INTO audit.events (
      actor_user_id, action, target_type, target_id, detail
    ) VALUES (
      '95000000-0000-4000-8000-000000000001',
      'rockdev.mergin.project.disabled',
      'rockdev.mergin_project',
      'mergin-provisioning-test',
      jsonb_build_object(
        'providerNamespace', 'mergin-provisioning-test-provider',
        'upstreamProjectId', '96000000-0000-4000-8000-000000000001'::uuid,
        'projectPath', 'field/provisioning-test',
        'reason', 'forged disablement'
      )
    ) RETURNING id INTO forged_disable_event_id;
    UPDATE rockdev.mergin_projects
    SET activated_at = clock_timestamp(),
        activated_by_user_id = '95000000-0000-4000-8000-000000000001',
        activation_audit_event_id = registration_audit_event_id,
        disabled_at = clock_timestamp(),
        disabled_by_user_id = '95000000-0000-4000-8000-000000000001',
        disable_reason = 'forged disablement',
        disable_audit_event_id = forged_disable_event_id
    WHERE id = 'mergin-provisioning-test';
    RAISE EXCEPTION 'project disablement injected forged activation evidence';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'project disablement injected forged activation evidence'
       OR position('activation evidence is immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  IF EXISTS (
    SELECT 1 FROM rockdev.mergin_projects
    WHERE id = 'mergin-provisioning-test'
      AND (activated_at IS NOT NULL OR disabled_at IS NOT NULL)
  ) OR EXISTS (
    SELECT 1 FROM audit.events
    WHERE action = 'rockdev.mergin.project.disabled'
      AND target_id = 'mergin-provisioning-test'
  ) THEN
    RAISE EXCEPTION 'rejected forged project transition retained evidence';
  END IF;
END;
$test$;

SELECT rockdev.begin_mergin_provisioning_run(
  'mergin-provisioning-test-provider',
  jsonb_build_object(
    'schemaVersion', 1,
    'providerNamespace', 'mergin-provisioning-test-provider',
    'merginOrigin', 'https://mergin-test.example.com',
    'workspaceName', 'field',
    'accounts', jsonb_build_array(jsonb_build_object(
      'topomareUserId', '95000000-0000-4000-8000-000000000002'::uuid,
      'credentialSecretRef', 'secret://test-only/mergin/provisioning-account',
      'state', 'active',
      'disableReason', NULL
    )),
    'projects', jsonb_build_array(jsonb_build_object(
      'localProjectId', 'mergin-provisioning-test',
      'projectName', 'provisioning-test',
      'fieldSchemaVersion', 'rockdev-field-v1',
      'state', 'active',
      'disableReason', NULL,
      'memberships', jsonb_build_array(jsonb_build_object(
        'topomareUserId', '95000000-0000-4000-8000-000000000002'::uuid,
        'role', 'writer',
        'state', 'active',
        'revokeReason', NULL
      ))
    ))
  ),
  'field',
  'https://mergin-test.example.com',
  2,
  false,
  '95000000-0000-4000-8000-000000000001'
) AS access_run_id \gset

SELECT rockdev.plan_mergin_provisioning_operation(
  :access_run_id,
  'account:create:95000000-0000-4000-8000-000000000002',
  'ACCOUNT_CREATE',
  jsonb_build_object(
    'schemaVersion', 1,
    'providerNamespace', 'mergin-provisioning-test-provider',
    'topomareUserId', '95000000-0000-4000-8000-000000000002'::uuid,
    'merginUsername', 'tm-95000000000040008000000000000002',
    'email', 'tm-95000000000040008000000000000002@example.com',
    'credentialSecretRef', 'secret://test-only/mergin/provisioning-account',
    'desiredState', 'active',
    'compensationReason', 'account provisioning interrupted'
  ),
  '95000000-0000-4000-8000-000000000001'
) AS account_operation_id \gset

SELECT rockdev.plan_mergin_provisioning_operation(
  :access_run_id,
  'membership:grant:mergin-provisioning-test:95000000-0000-4000-8000-000000000002',
  'MEMBERSHIP_GRANT',
  jsonb_build_object(
    'schemaVersion', 1,
    'providerNamespace', 'mergin-provisioning-test-provider',
    'localProjectId', 'mergin-provisioning-test',
    'topomareUserId', '95000000-0000-4000-8000-000000000002'::uuid,
    'merginUsername', 'tm-95000000000040008000000000000002',
    'role', 'writer',
    'compensationReason', 'membership provisioning interrupted',
    'retireAccountOnCompensation', true
  ),
  '95000000-0000-4000-8000-000000000001'
) AS membership_operation_id \gset

SELECT rockdev.seal_mergin_provisioning_run(
  :access_run_id,
  '95000000-0000-4000-8000-000000000001'
);
SELECT rockdev.verify_mergin_provisioning_operation(
  :account_operation_id,
  'APPLIED',
  jsonb_build_object(
    'upstreamUserId', 52,
    'merginUsername', 'tm-95000000000040008000000000000002',
    'email', 'tm-95000000000040008000000000000002@example.com',
    'active', true,
    'isAdmin', false
  ),
  '95000000-0000-4000-8000-000000000001'
);
SELECT rockdev.verify_mergin_provisioning_operation(
  :membership_operation_id,
  'APPLIED',
  jsonb_build_object(
    'upstreamProjectId', '96000000-0000-4000-8000-000000000001'::uuid,
    'upstreamUserId', 52,
    'merginUsername', 'tm-95000000000040008000000000000002',
    'role', 'writer',
    'present', true
  ),
  '95000000-0000-4000-8000-000000000001'
);
SELECT rockdev.verify_mergin_provisioning_run(
  :access_run_id,
  '95000000-0000-4000-8000-000000000001'
);

DO $test$
BEGIN
  IF rockdev.mergin_username_for_user(
       '95000000-0000-4000-8000-000000000002'
     ) <> 'tm-95000000000040008000000000000002' THEN
    RAISE EXCEPTION 'Mergin username derivation is not the exact UUID-only contract';
  END IF;

  BEGIN
    PERFORM rockdev.apply_mergin_account_projection(
      '95000000-0000-4000-8000-000000000002',
      'mergin-provisioning-test-provider',
      52,
      'secret://test-only/mergin/provisioning-account',
      '95000000-0000-4000-8000-000000000003',
      (SELECT id FROM rockdev.mergin_provisioning_operations
       WHERE operation_key =
         'account:create:95000000-0000-4000-8000-000000000002')
    );
    RAISE EXCEPTION 'non-administrator provisioned a Mergin account';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'non-administrator provisioned a Mergin account'
       OR position('lacks effective rockdev.admin' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

SELECT rockdev.apply_mergin_account_projection(
  '95000000-0000-4000-8000-000000000002',
  'mergin-provisioning-test-provider',
  52,
  'secret://test-only/mergin/provisioning-account',
  '95000000-0000-4000-8000-000000000001',
  :account_operation_id
);
SELECT rockdev.apply_mergin_account_projection(
  '95000000-0000-4000-8000-000000000002',
  'mergin-provisioning-test-provider',
  52,
  'secret://test-only/mergin/provisioning-account',
  '95000000-0000-4000-8000-000000000001',
  :account_operation_id
);

DO $test$
BEGIN
  IF (
    SELECT count(*) FROM audit.events
    WHERE action = 'rockdev.mergin.account.provisioned'
      AND target_id = '95000000-0000-4000-8000-000000000002'
  ) <> 1 THEN
    RAISE EXCEPTION 'idempotent Mergin account provisioning duplicated its audit';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.mergin_account_projections AS account
    JOIN audit.events AS event ON event.id = account.provisioning_audit_event_id
    WHERE account.user_id = '95000000-0000-4000-8000-000000000002'
      AND account.provider_namespace = 'mergin-provisioning-test-provider'
      AND account.upstream_user_id = 52
      AND account.mergin_username = 'tm-95000000000040008000000000000002'
      AND account.provisioned_by_user_id = '95000000-0000-4000-8000-000000000001'
      AND account.active
      AND event.detail ->> 'usernameMethod' = 'TOPOMARE_UUID_V1'
  ) THEN
    RAISE EXCEPTION 'Mergin account projection is not bound to exact immutable evidence';
  END IF;

  BEGIN
    PERFORM rockdev.apply_mergin_account_projection(
      '95000000-0000-4000-8000-000000000002',
      'mergin-provisioning-test-provider',
      53,
      'secret://test-only/mergin/provisioning-account',
      '95000000-0000-4000-8000-000000000001',
      (SELECT id FROM rockdev.mergin_provisioning_operations
       WHERE operation_key =
         'account:create:95000000-0000-4000-8000-000000000002')
    );
    RAISE EXCEPTION 'changed upstream account identity was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'changed upstream account identity was accepted'
       OR position('conflicts with verified operation intent' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    UPDATE rockdev.mergin_account_projections
    SET mergin_username = 'tm-00000000000040008000000000000000'
    WHERE user_id = '95000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'direct Mergin username rewrite was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'direct Mergin username rewrite was accepted'
       OR position('identity is immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

SELECT rockdev.apply_mergin_project_membership(
  'mergin-provisioning-test',
  '95000000-0000-4000-8000-000000000002',
  52,
  'writer',
  '95000000-0000-4000-8000-000000000001',
  :membership_operation_id
);
SELECT rockdev.apply_mergin_project_membership(
  'mergin-provisioning-test',
  '95000000-0000-4000-8000-000000000002',
  52,
  'writer',
  '95000000-0000-4000-8000-000000000001',
  :membership_operation_id
);
SELECT rockdev.finalize_mergin_provisioning_run(
  :access_run_id,
  '95000000-0000-4000-8000-000000000001'
);
SELECT rockdev.activate_mergin_project(
  'mergin-provisioning-test',
  '95000000-0000-4000-8000-000000000001'
);
SELECT rockdev.activate_mergin_project(
  'mergin-provisioning-test',
  '95000000-0000-4000-8000-000000000001'
);

-- Cursor-only resource updates must not require the intake worker to read the
-- operator-only provisioning ledger.  The deferred closure still runs for an
-- insert or any change to its operation/audit linkage columns.
SET CONSTRAINTS rockdev.rockdev_mergin_project_registration_operation_closure IMMEDIATE;
SET CONSTRAINTS rockdev.rockdev_mergin_project_registration_operation_closure DEFERRED;
CREATE ROLE mergin_cursor_closure_test NOLOGIN NOINHERIT;
GRANT USAGE ON SCHEMA rockdev TO mergin_cursor_closure_test;
GRANT SELECT ON rockdev.mergin_projects TO mergin_cursor_closure_test;
GRANT UPDATE (
  last_reconciled_version, last_changeset_sha256, last_reconciled_at,
  last_reconciled_batch_id
) ON rockdev.mergin_projects TO mergin_cursor_closure_test;
SET LOCAL ROLE mergin_cursor_closure_test;
DO $test$
BEGIN
  IF has_table_privilege(
    current_user,
    'rockdev.mergin_provisioning_operations',
    'SELECT'
  ) THEN
    RAISE EXCEPTION 'cursor closure test role can read the provisioning ledger';
  END IF;
END;
$test$;
UPDATE rockdev.mergin_projects
SET last_reconciled_version = last_reconciled_version,
    last_changeset_sha256 = last_changeset_sha256,
    last_reconciled_at = last_reconciled_at,
    last_reconciled_batch_id = last_reconciled_batch_id
WHERE id = 'mergin-provisioning-test';
SET CONSTRAINTS rockdev.rockdev_mergin_project_registration_operation_closure IMMEDIATE;
RESET ROLE;
SET CONSTRAINTS rockdev.rockdev_mergin_project_registration_operation_closure DEFERRED;

UPDATE iam.users
SET status = 'SUSPENDED'
WHERE id = '95000000-0000-4000-8000-000000000001';
UPDATE iam.applications SET enabled = false WHERE key = 'rockdev';

DO $test$
BEGIN
  BEGIN
    PERFORM rockdev.begin_mergin_provisioning_run(
      'mergin-disabled-create-test',
      jsonb_build_object(
        'schemaVersion', 1,
        'providerNamespace', 'mergin-disabled-create-test',
        'merginOrigin', 'https://mergin-test.example.com',
        'workspaceName', 'field',
        'accounts', '[]'::jsonb,
        'projects', jsonb_build_array(jsonb_build_object(
          'localProjectId', 'disabled-create-test',
          'projectName', 'disabled-create-test',
          'fieldSchemaVersion', 'rockdev-field-v1',
          'state', 'active',
          'disableReason', NULL,
          'memberships', '[]'::jsonb
        ))
      ),
      'field',
      'https://mergin-test.example.com',
      0,
      false,
      '95000000-0000-4000-8000-000000000004'
    );
    RAISE EXCEPTION 'globally disabled Rockdev accepted a create-capable Mergin run';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'globally disabled Rockdev accepted a create-capable Mergin run'
       OR position('Rockdev must be enabled' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

SELECT rockdev.begin_mergin_provisioning_run(
  'mergin-provisioning-test-provider',
  jsonb_build_object(
    'schemaVersion', 1,
    'providerNamespace', 'mergin-provisioning-test-provider',
    'merginOrigin', 'https://mergin-test.example.com',
    'workspaceName', 'field',
    'accounts', jsonb_build_array(jsonb_build_object(
      'topomareUserId', '95000000-0000-4000-8000-000000000002'::uuid,
      'credentialSecretRef', 'secret://test-only/mergin/provisioning-account',
      'state', 'disabled',
      'disableReason', 'field access retired'
    )),
    'projects', jsonb_build_array(jsonb_build_object(
      'localProjectId', 'mergin-provisioning-test',
      'projectName', 'provisioning-test',
      'fieldSchemaVersion', 'rockdev-field-v1',
      'state', 'disabled',
      'disableReason', 'field project retired',
      'memberships', jsonb_build_array(jsonb_build_object(
        'topomareUserId', '95000000-0000-4000-8000-000000000002'::uuid,
        'role', 'writer',
        'state', 'revoked',
        'revokeReason', 'field assignment ended'
      ))
    ))
  ),
  'field',
  'https://mergin-test.example.com',
  2,
  true,
  '95000000-0000-4000-8000-000000000004'
) AS retirement_run_id \gset

SELECT rockdev.plan_mergin_provisioning_operation(
  :retirement_run_id,
  'membership:revoke:mergin-provisioning-test:95000000-0000-4000-8000-000000000002',
  'MEMBERSHIP_REVOKE',
  jsonb_build_object(
    'schemaVersion', 1,
    'providerNamespace', 'mergin-provisioning-test-provider',
    'localProjectId', 'mergin-provisioning-test',
    'topomareUserId', '95000000-0000-4000-8000-000000000002'::uuid,
    'merginUsername', 'tm-95000000000040008000000000000002',
    'role', 'writer',
    'reason', 'field assignment ended'
  ),
  '95000000-0000-4000-8000-000000000004'
) AS revoke_operation_id \gset

SELECT rockdev.plan_mergin_provisioning_operation(
  :retirement_run_id,
  'account:disable:95000000-0000-4000-8000-000000000002',
  'ACCOUNT_DISABLE',
  jsonb_build_object(
    'schemaVersion', 1,
    'providerNamespace', 'mergin-provisioning-test-provider',
    'topomareUserId', '95000000-0000-4000-8000-000000000002'::uuid,
    'merginUsername', 'tm-95000000000040008000000000000002',
    'reason', 'field access retired'
  ),
  '95000000-0000-4000-8000-000000000004'
) AS disable_operation_id \gset

SELECT rockdev.seal_mergin_provisioning_run(
  :retirement_run_id,
  '95000000-0000-4000-8000-000000000004'
);
DO $test$
DECLARE
  target_revoke_operation_id bigint;
BEGIN
  SELECT id INTO target_revoke_operation_id
  FROM rockdev.mergin_provisioning_operations
  WHERE operation_key =
    'membership:revoke:mergin-provisioning-test:95000000-0000-4000-8000-000000000002';
  BEGIN
    PERFORM rockdev.verify_mergin_provisioning_operation(
      target_revoke_operation_id,
      'COMPENSATED',
      jsonb_build_object(
        'upstreamProjectId', '96000000-0000-4000-8000-000000000001'::uuid,
        'upstreamUserId', 52,
        'merginUsername', 'tm-95000000000040008000000000000002',
        'role', 'writer',
        'present', false
      ),
      '95000000-0000-4000-8000-000000000004'
    );
    RAISE EXCEPTION 'retirement operation accepted a compensation outcome';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'retirement operation accepted a compensation outcome'
       OR position('retirement operations cannot use compensation outcomes' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;
SELECT rockdev.verify_mergin_provisioning_operation(
  :revoke_operation_id,
  'APPLIED',
  jsonb_build_object(
    'upstreamProjectId', '96000000-0000-4000-8000-000000000001'::uuid,
    'upstreamUserId', 52,
    'merginUsername', 'tm-95000000000040008000000000000002',
    'role', 'writer',
    'present', false
  ),
  '95000000-0000-4000-8000-000000000004'
);
SELECT rockdev.verify_mergin_provisioning_operation(
  :disable_operation_id,
  'APPLIED',
  jsonb_build_object(
    'upstreamUserId', 52,
    'merginUsername', 'tm-95000000000040008000000000000002',
    'email', 'tm-95000000000040008000000000000002@example.com',
    'active', false,
    'isAdmin', false
  ),
  '95000000-0000-4000-8000-000000000004'
);
SELECT rockdev.verify_mergin_provisioning_run(
  :retirement_run_id,
  '95000000-0000-4000-8000-000000000004'
);

DO $test$
DECLARE
  forged_account_disable_event_id bigint;
BEGIN
  IF (
    SELECT count(*) FROM audit.events
    WHERE action = 'rockdev.mergin.membership.granted'
      AND target_id = 'mergin-provisioning-test:95000000-0000-4000-8000-000000000002'
  ) <> 1 OR (
    SELECT count(*) FROM audit.events
    WHERE action = 'rockdev.mergin.project.activated'
      AND target_id = 'mergin-provisioning-test'
  ) <> 1 THEN
    RAISE EXCEPTION 'idempotent Mergin membership or activation duplicated an audit';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.mergin_project_memberships AS membership
    JOIN audit.events AS event ON event.id = membership.grant_audit_event_id
    WHERE membership.project_id = 'mergin-provisioning-test'
      AND membership.user_id = '95000000-0000-4000-8000-000000000002'
      AND membership.upstream_user_id = 52
      AND membership.mergin_username = 'tm-95000000000040008000000000000002'
      AND membership.role = 'writer'
      AND membership.active
      AND event.detail ->> 'role' = 'writer'
  ) OR NOT EXISTS (
    SELECT 1 FROM rockdev.mergin_projects
    WHERE id = 'mergin-provisioning-test' AND enabled
      AND activation_audit_event_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Mergin membership or activation evidence is incomplete';
  END IF;

  BEGIN
    INSERT INTO audit.events (
      actor_user_id, action, target_type, target_id, detail
    ) VALUES (
      '95000000-0000-4000-8000-000000000004',
      'rockdev.mergin.account.disabled',
      'rockdev.mergin_account',
      '95000000-0000-4000-8000-000000000002',
      jsonb_build_object(
        'providerNamespace', 'mergin-provisioning-test-provider',
        'upstreamUserId', 52,
        'merginUsername', 'tm-95000000000040008000000000000002',
        'reason', 'forged account disablement'
      )
    ) RETURNING id INTO forged_account_disable_event_id;
    UPDATE rockdev.mergin_account_projections
    SET active = false,
        revoked_at = clock_timestamp(),
        revoked_by_user_id = '95000000-0000-4000-8000-000000000004',
        revocation_reason = 'forged account disablement',
        revocation_audit_event_id = forged_account_disable_event_id
    WHERE user_id = '95000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'direct update disabled an account with an active membership';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'direct update disabled an account with an active membership'
       OR position('memberships must be revoked' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    PERFORM rockdev.disable_mergin_account_projection(
      '95000000-0000-4000-8000-000000000002',
      '95000000-0000-4000-8000-000000000004',
      'field access retired',
      (SELECT id FROM rockdev.mergin_provisioning_operations
       WHERE operation_key =
         'account:disable:95000000-0000-4000-8000-000000000002')
    );
    RAISE EXCEPTION 'Mergin account was disabled with an active membership';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Mergin account was disabled with an active membership'
       OR position('memberships must be revoked' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

SELECT rockdev.revoke_mergin_project_membership(
  'mergin-provisioning-test',
  '95000000-0000-4000-8000-000000000002',
  '95000000-0000-4000-8000-000000000004',
  'field assignment ended',
  :revoke_operation_id
);
SELECT rockdev.revoke_mergin_project_membership(
  'mergin-provisioning-test',
  '95000000-0000-4000-8000-000000000002',
  '95000000-0000-4000-8000-000000000004',
  'field assignment ended',
  :revoke_operation_id
);
SELECT rockdev.disable_mergin_account_projection(
  '95000000-0000-4000-8000-000000000002',
  '95000000-0000-4000-8000-000000000004',
  'field access retired',
  :disable_operation_id
);
SELECT rockdev.disable_mergin_account_projection(
  '95000000-0000-4000-8000-000000000002',
  '95000000-0000-4000-8000-000000000004',
  'field access retired',
  :disable_operation_id
);
SELECT rockdev.disable_mergin_project(
  'mergin-provisioning-test',
  '95000000-0000-4000-8000-000000000004',
  'field project retired'
);
SELECT rockdev.finalize_mergin_provisioning_run(
  :retirement_run_id,
  '95000000-0000-4000-8000-000000000004'
);
SELECT rockdev.disable_mergin_project(
  'mergin-provisioning-test',
  '95000000-0000-4000-8000-000000000004',
  'field project retired'
);

UPDATE iam.applications SET enabled = true WHERE key = 'rockdev';

DO $test$
BEGIN
  IF (
    SELECT count(*) FROM audit.events
    WHERE action = 'rockdev.mergin.membership.revoked'
      AND target_id = 'mergin-provisioning-test:95000000-0000-4000-8000-000000000002'
  ) <> 1 OR (
    SELECT count(*) FROM audit.events
    WHERE action = 'rockdev.mergin.account.disabled'
      AND target_id = '95000000-0000-4000-8000-000000000002'
  ) <> 1 OR (
    SELECT count(*) FROM audit.events
    WHERE action = 'rockdev.mergin.project.disabled'
      AND target_id = 'mergin-provisioning-test'
  ) <> 1 THEN
    RAISE EXCEPTION 'idempotent Mergin revocation or disablement duplicated an audit';
  END IF;
  IF EXISTS (
    SELECT 1 FROM rockdev.mergin_account_projections
    WHERE user_id = '95000000-0000-4000-8000-000000000002'
      AND (active OR revocation_reason <> 'field access retired')
  ) OR EXISTS (
    SELECT 1 FROM rockdev.mergin_project_memberships
    WHERE project_id = 'mergin-provisioning-test'
      AND user_id = '95000000-0000-4000-8000-000000000002'
      AND (active OR revocation_reason <> 'field assignment ended')
  ) OR EXISTS (
    SELECT 1 FROM rockdev.mergin_projects
    WHERE id = 'mergin-provisioning-test'
      AND (enabled OR disable_reason <> 'field project retired')
  ) OR EXISTS (
    SELECT 1 FROM rockdev.mergin_account_projections
    WHERE user_id = '95000000-0000-4000-8000-000000000002'
      AND (
        provisioned_by_user_id <> '95000000-0000-4000-8000-000000000001'
        OR revoked_by_user_id <> '95000000-0000-4000-8000-000000000004'
      )
  ) OR EXISTS (
    SELECT 1 FROM rockdev.mergin_project_memberships
    WHERE project_id = 'mergin-provisioning-test'
      AND user_id = '95000000-0000-4000-8000-000000000002'
      AND (
        granted_by_user_id <> '95000000-0000-4000-8000-000000000001'
        OR revoked_by_user_id <> '95000000-0000-4000-8000-000000000004'
      )
  ) OR EXISTS (
    SELECT 1 FROM rockdev.mergin_projects
    WHERE id = 'mergin-provisioning-test'
      AND (
        registrar_user_id <> '95000000-0000-4000-8000-000000000001'
        OR disabled_by_user_id <> '95000000-0000-4000-8000-000000000004'
      )
  ) THEN
    RAISE EXCEPTION 'Mergin one-way lifecycle or successor provenance is not exact';
  END IF;

  BEGIN
    PERFORM rockdev.activate_mergin_project(
      'mergin-provisioning-test',
      '95000000-0000-4000-8000-000000000004'
    );
    RAISE EXCEPTION 'disabled Mergin project was reactivated';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'disabled Mergin project was reactivated'
       OR position('cannot be reactivated' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    UPDATE rockdev.mergin_project_memberships
    SET role = 'reader'
    WHERE project_id = 'mergin-provisioning-test'
      AND user_id = '95000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'revoked Mergin membership role was rewritten';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'revoked Mergin membership role was rewritten'
       OR position('identity and role are immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    UPDATE rockdev.mergin_projects
    SET id = id
    WHERE id = 'mergin-provisioning-test';
    RAISE EXCEPTION 'disabled Mergin project accepted a no-op update';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'disabled Mergin project accepted a no-op update'
       OR position('disabled Mergin project registrations are immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    DELETE FROM rockdev.mergin_account_projections
    WHERE user_id = '95000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'Mergin account projection was deleted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Mergin account projection was deleted'
       OR position('disable the account projection instead' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  SET CONSTRAINTS ALL IMMEDIATE;
  BEGIN
    TRUNCATE rockdev.mergin_project_memberships;
    RAISE EXCEPTION 'Mergin memberships were truncated';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Mergin memberships were truncated'
       OR position('cannot be truncated' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

ROLLBACK;
