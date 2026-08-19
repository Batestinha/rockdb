\set ON_ERROR_STOP on

BEGIN;

UPDATE iam.applications SET enabled = true WHERE key = 'rockdev';

INSERT INTO iam.principals (id, kind)
VALUES ('b1000000-0000-4000-8000-000000000001', 'USER');
INSERT INTO iam.users (id, status, display_name)
VALUES (
  'b1000000-0000-4000-8000-000000000001',
  'ACTIVE',
  'Mergin poll evidence test operator'
);
INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
SELECT
  'b1000000-0000-4000-8000-000000000001',
  role_row.id,
  'db-test-020',
  'b1000000-0000-4000-8000-000000000001'
FROM iam.roles AS role_row
WHERE role_row.application_key = 'rockdev' AND role_row.key = 'admin';

SELECT run_id AS poll_mergin_run_id, operation_ids AS poll_mergin_operation_ids
FROM pg_temp.prepare_mergin_provisioning_ledger_fixture(
  'mergin-poll-evidence-provider',
  jsonb_build_object(
    'schemaVersion', 1,
    'providerNamespace', 'mergin-poll-evidence-provider',
    'merginOrigin', 'https://mergin-test.example.com',
    'workspaceName', 'test',
    'accounts', '[]'::jsonb,
    'projects', jsonb_build_array(jsonb_build_object(
      'localProjectId', 'poll-evidence-test',
      'projectName', 'poll-evidence',
      'fieldSchemaVersion', 'rockdev-field-v1',
      'state', 'active',
      'disableReason', NULL,
      'memberships', '[]'::jsonb
    ))
  ),
  'test',
  'https://mergin-test.example.com',
  false,
  'b1000000-0000-4000-8000-000000000001',
  jsonb_build_array(jsonb_build_object(
    'operationKey', 'project:create:poll-evidence-test',
    'operationType', 'PROJECT_CREATE',
    'intent', jsonb_build_object(
      'schemaVersion', 1,
      'providerNamespace', 'mergin-poll-evidence-provider',
      'localProjectId', 'poll-evidence-test',
      'projectPath', 'test/poll-evidence',
      'fieldSchemaVersion', 'rockdev-field-v1',
      'creatorUpstreamUserId', 201,
      'desiredState', 'active',
      'compensationReason', 'database fixture provisioning interrupted'
    ),
    'outcome', 'APPLIED',
    'evidence', jsonb_build_object(
      'upstreamProjectId', 'b2000000-0000-4000-8000-000000000001'::uuid,
      'projectPath', 'test/poll-evidence',
      'creatorUpstreamUserId', 201,
      'public', false,
      'version', 'v0',
      'fileCount', 0,
      'filesSha256', repeat('0', 64)
    )
  ))
) \gset

SELECT rockdev.register_mergin_project(
  'poll-evidence-test',
  'mergin-poll-evidence-provider',
  'b2000000-0000-4000-8000-000000000001',
  'test/poll-evidence',
  'rockdev-field-v1',
  'b1000000-0000-4000-8000-000000000001',
  (:'poll_mergin_operation_ids'::jsonb
    ->> 'project:create:poll-evidence-test')::bigint,
  false
);
SELECT rockdev.finalize_mergin_provisioning_run(
  :poll_mergin_run_id,
  'b1000000-0000-4000-8000-000000000001'
);
SELECT rockdev.activate_mergin_project(
  'poll-evidence-test',
  'b1000000-0000-4000-8000-000000000001'
);

INSERT INTO rockdev.intake_batches (
  id, project_id, project_version, field_schema_version, changeset_sha256,
  version_manifest_sha256, mergin_author, actor_user_id, payload, outcome,
  provenance_kind, change_count, applied_count, quarantined_count, finalized_at
) VALUES (
  'b3000000-0000-4000-8000-000000000001',
  'poll-evidence-test', 0, 'rockdev-field-v1', repeat('0', 64),
  repeat('1', 64), 'upstream-project-creator',
  'b1000000-0000-4000-8000-000000000001',
  jsonb_build_object(
    'schemaVersion', 1,
    'provenanceKind', 'MERGIN_NATIVE_EMPTY_V0',
    'providerNamespace', 'mergin-poll-evidence-provider',
    'upstreamProjectId', 'b2000000-0000-4000-8000-000000000001',
    'projectPath', 'test/poll-evidence',
    'projectVersion', 0,
    'versionManifestSha256', repeat('1', 64),
    'merginAuthor', 'upstream-project-creator',
    'changes', '[]'::jsonb
  ),
  'APPLIED', 'MERGIN_NATIVE_EMPTY_V0', 0, 0, 0, clock_timestamp()
);

INSERT INTO rockdev.mergin_poll_attempts (
  id, cycle_id, project_id, requested_version, worker_instance_id
) VALUES (
  'b4000000-0000-4000-8000-000000000001',
  'b5000000-0000-4000-8000-000000000001',
  'poll-evidence-test', 0, 'worker.test-1'
);

UPDATE rockdev.mergin_poll_attempts
SET finalized_at = clock_timestamp(),
    outcome = 'APPLIED',
    intake_batch_id = 'b3000000-0000-4000-8000-000000000001',
    change_count = 0,
    applied_count = 0,
    quarantined_count = 0
WHERE id = 'b4000000-0000-4000-8000-000000000001';

DO $test$
BEGIN
  BEGIN
    UPDATE rockdev.mergin_poll_attempts
    SET worker_instance_id = 'rewritten-worker'
    WHERE id = 'b4000000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'expected finalized poll evidence immutability';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%finalized Mergin poll attempt evidence is immutable%' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    DELETE FROM rockdev.mergin_poll_attempts
    WHERE id = 'b4000000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'expected poll evidence delete rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%Mergin poll attempt evidence cannot be deleted%' THEN
      RAISE;
    END IF;
  END;
END;
$test$;

INSERT INTO rockdev.mergin_poll_attempts (
  id, cycle_id, project_id, requested_version, worker_instance_id
) VALUES (
  'b4000000-0000-4000-8000-000000000002',
  'b5000000-0000-4000-8000-000000000002',
  'poll-evidence-test', 1, 'worker.test-1'
);

UPDATE rockdev.mergin_poll_attempts
SET finalized_at = clock_timestamp(),
    outcome = 'FAILED',
    error_kind = 'MerginCeHttpTransportError',
    error_code = 'geopackage_schema_drift',
    failure_fingerprint_sha256 = repeat('f', 64),
    consecutive_failure_count = 1,
    retry_not_before = clock_timestamp() + interval '1 minute'
WHERE id = 'b4000000-0000-4000-8000-000000000002';

DO $test$
DECLARE
  failure rockdev.mergin_poll_attempts%ROWTYPE;
BEGIN
  SELECT * INTO STRICT failure
  FROM rockdev.mergin_poll_attempts
  WHERE id = 'b4000000-0000-4000-8000-000000000002';

  IF failure.outcome <> 'FAILED'
     OR failure.error_code <> 'geopackage_schema_drift'
     OR failure.failure_fingerprint_sha256 <> repeat('f', 64)
     OR failure.consecutive_failure_count <> 1
     OR failure.retry_not_before IS NULL THEN
    RAISE EXCEPTION 'durable Mergin failure quarantine evidence was not retained';
  END IF;
END;
$test$;

DO $test$
BEGIN
  BEGIN
    INSERT INTO rockdev.mergin_poll_attempts (
      id, cycle_id, project_id, requested_version, worker_instance_id,
      finalized_at, outcome, intake_batch_id,
      change_count, applied_count, quarantined_count
    ) VALUES (
      'b4000000-0000-4000-8000-000000000003',
      'b5000000-0000-4000-8000-000000000003',
      'poll-evidence-test', 1, 'worker.test-1', clock_timestamp(),
      'APPLIED', 'b3000000-0000-4000-8000-000000000001', 0, 0, 0
    );
    RAISE EXCEPTION 'expected cross-version intake batch rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%does not match its exact finalized intake batch%' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    INSERT INTO rockdev.mergin_poll_attempts (
      id, cycle_id, project_id, requested_version, worker_instance_id,
      finalized_at, outcome, intake_batch_id,
      change_count, applied_count, quarantined_count
    ) VALUES (
      'b4000000-0000-4000-8000-000000000004',
      'b5000000-0000-4000-8000-000000000004',
      'poll-evidence-test', 0, 'worker.test-1', clock_timestamp(),
      'APPLIED_WITH_QUARANTINE', 'b3000000-0000-4000-8000-000000000001', 0, 0, 0
    );
    RAISE EXCEPTION 'expected cross-outcome intake batch rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%does not match its exact finalized intake batch%' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    INSERT INTO rockdev.mergin_poll_attempts (
      id, cycle_id, project_id, requested_version, worker_instance_id,
      finalized_at, outcome, intake_batch_id,
      change_count, applied_count, quarantined_count
    ) VALUES (
      'b4000000-0000-4000-8000-000000000005',
      'b5000000-0000-4000-8000-000000000005',
      'poll-evidence-test', 0, 'worker.test-1', clock_timestamp(),
      'REPLAYED', 'b3000000-0000-4000-8000-000000000001', 1, 1, 0
    );
    RAISE EXCEPTION 'expected mismatched intake batch counts rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%does not match its exact finalized intake batch%' THEN
      RAISE;
    END IF;
  END;
END;
$test$;

ROLLBACK;
