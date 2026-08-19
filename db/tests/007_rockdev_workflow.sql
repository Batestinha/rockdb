\set ON_ERROR_STOP on

BEGIN;

INSERT INTO iam.principals (id, kind)
VALUES
  ('10000000-0000-4000-8000-000000000001', 'USER'),
  ('10000000-0000-4000-8000-000000000002', 'USER');
INSERT INTO iam.users (id, status, display_name)
VALUES
  ('10000000-0000-4000-8000-000000000001', 'ACTIVE', 'Rockdev migration scout'),
  ('10000000-0000-4000-8000-000000000002', 'ACTIVE', 'Rockdev migration uploader');

UPDATE iam.applications SET enabled = true WHERE key = 'rockdev';
INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
SELECT
  '10000000-0000-4000-8000-000000000001', role_row.id,
  'rockdev-migration-test', '10000000-0000-4000-8000-000000000001'
FROM iam.roles AS role_row
WHERE role_row.application_key = 'rockdev' AND role_row.key = 'admin';

SELECT run_id AS workflow_mergin_run_id, operation_ids AS workflow_mergin_operation_ids
FROM pg_temp.prepare_mergin_provisioning_ledger_fixture(
  'test-ce',
  jsonb_build_object(
    'schemaVersion', 1,
    'providerNamespace', 'test-ce',
    'merginOrigin', 'https://mergin-test.example.com',
    'workspaceName', 'test',
    'accounts', jsonb_build_array(jsonb_build_object(
      'topomareUserId', '10000000-0000-4000-8000-000000000001'::uuid,
      'credentialSecretRef', 'secret://test-only/mergin/migration-scout',
      'state', 'active',
      'disableReason', NULL
    )),
    'projects', jsonb_build_array(
      jsonb_build_object(
        'localProjectId', 'migration-project-one',
        'projectName', 'project-one',
        'fieldSchemaVersion', 'rockdev-qgis-v1',
        'state', 'active',
        'disableReason', NULL,
        'memberships', jsonb_build_array(jsonb_build_object(
          'topomareUserId', '10000000-0000-4000-8000-000000000001'::uuid,
          'role', 'writer',
          'state', 'active',
          'revokeReason', NULL
        ))
      ),
      jsonb_build_object(
        'localProjectId', 'migration-project-two',
        'projectName', 'project-two',
        'fieldSchemaVersion', 'rockdev-qgis-v1',
        'state', 'active',
        'disableReason', NULL,
        'memberships', jsonb_build_array(jsonb_build_object(
          'topomareUserId', '10000000-0000-4000-8000-000000000001'::uuid,
          'role', 'writer',
          'state', 'active',
          'revokeReason', NULL
        ))
      )
    )
  ),
  'test',
  'https://mergin-test.example.com',
  false,
  '10000000-0000-4000-8000-000000000001',
  jsonb_build_array(
    jsonb_build_object(
      'operationKey', 'account:create:10000000-0000-4000-8000-000000000001',
      'operationType', 'ACCOUNT_CREATE',
      'intent', jsonb_build_object(
        'schemaVersion', 1, 'providerNamespace', 'test-ce',
        'topomareUserId', '10000000-0000-4000-8000-000000000001'::uuid,
        'merginUsername', 'tm-10000000000040008000000000000001',
        'email', 'tm-10000000000040008000000000000001@example.com',
        'credentialSecretRef', 'secret://test-only/mergin/migration-scout',
        'desiredState', 'active',
        'compensationReason', 'database fixture provisioning interrupted'
      ),
      'outcome', 'APPLIED',
      'evidence', jsonb_build_object(
        'upstreamUserId', 101,
        'merginUsername', 'tm-10000000000040008000000000000001',
        'email', 'tm-10000000000040008000000000000001@example.com',
        'active', true, 'isAdmin', false
      )
    ),
    jsonb_build_object(
      'operationKey', 'project:create:migration-project-one',
      'operationType', 'PROJECT_CREATE',
      'intent', jsonb_build_object(
        'schemaVersion', 1, 'providerNamespace', 'test-ce',
        'localProjectId', 'migration-project-one',
        'projectPath', 'test/project-one',
        'fieldSchemaVersion', 'rockdev-qgis-v1',
        'creatorUpstreamUserId', 101, 'desiredState', 'active',
        'compensationReason', 'database fixture provisioning interrupted'
      ),
      'outcome', 'APPLIED',
      'evidence', jsonb_build_object(
        'upstreamProjectId', '11000000-0000-4000-8000-000000000001'::uuid,
        'projectPath', 'test/project-one', 'creatorUpstreamUserId', 101,
        'public', false, 'version', 'v0', 'fileCount', 0,
        'filesSha256', repeat('0', 64)
      )
    ),
    jsonb_build_object(
      'operationKey', 'project:create:migration-project-two',
      'operationType', 'PROJECT_CREATE',
      'intent', jsonb_build_object(
        'schemaVersion', 1, 'providerNamespace', 'test-ce',
        'localProjectId', 'migration-project-two',
        'projectPath', 'test/project-two',
        'fieldSchemaVersion', 'rockdev-qgis-v1',
        'creatorUpstreamUserId', 101, 'desiredState', 'active',
        'compensationReason', 'database fixture provisioning interrupted'
      ),
      'outcome', 'APPLIED',
      'evidence', jsonb_build_object(
        'upstreamProjectId', '11000000-0000-4000-8000-000000000002'::uuid,
        'projectPath', 'test/project-two', 'creatorUpstreamUserId', 101,
        'public', false, 'version', 'v0', 'fileCount', 0,
        'filesSha256', repeat('0', 64)
      )
    ),
    jsonb_build_object(
      'operationKey',
        'membership:grant:migration-project-one:10000000-0000-4000-8000-000000000001',
      'operationType', 'MEMBERSHIP_GRANT',
      'intent', jsonb_build_object(
        'schemaVersion', 1, 'providerNamespace', 'test-ce',
        'localProjectId', 'migration-project-one',
        'topomareUserId', '10000000-0000-4000-8000-000000000001'::uuid,
        'merginUsername', 'tm-10000000000040008000000000000001',
        'role', 'writer',
        'compensationReason', 'database fixture provisioning interrupted',
        'retireAccountOnCompensation', true
      ),
      'outcome', 'APPLIED',
      'evidence', jsonb_build_object(
        'upstreamProjectId', '11000000-0000-4000-8000-000000000001'::uuid,
        'upstreamUserId', 101,
        'merginUsername', 'tm-10000000000040008000000000000001',
        'role', 'writer', 'present', true
      )
    ),
    jsonb_build_object(
      'operationKey',
        'membership:grant:migration-project-two:10000000-0000-4000-8000-000000000001',
      'operationType', 'MEMBERSHIP_GRANT',
      'intent', jsonb_build_object(
        'schemaVersion', 1, 'providerNamespace', 'test-ce',
        'localProjectId', 'migration-project-two',
        'topomareUserId', '10000000-0000-4000-8000-000000000001'::uuid,
        'merginUsername', 'tm-10000000000040008000000000000001',
        'role', 'writer',
        'compensationReason', 'database fixture provisioning interrupted',
        'retireAccountOnCompensation', true
      ),
      'outcome', 'APPLIED',
      'evidence', jsonb_build_object(
        'upstreamProjectId', '11000000-0000-4000-8000-000000000002'::uuid,
        'upstreamUserId', 101,
        'merginUsername', 'tm-10000000000040008000000000000001',
        'role', 'writer', 'present', true
      )
    )
  )
) \gset

SELECT rockdev.apply_mergin_account_projection(
  '10000000-0000-4000-8000-000000000001',
  'test-ce',
  101,
  'secret://test-only/mergin/migration-scout',
  '10000000-0000-4000-8000-000000000001',
  (:'workflow_mergin_operation_ids'::jsonb
    ->> 'account:create:10000000-0000-4000-8000-000000000001')::bigint
);
SELECT rockdev.register_mergin_project(
  'migration-project-one', 'test-ce',
  '11000000-0000-4000-8000-000000000001', 'test/project-one',
  'rockdev-qgis-v1', '10000000-0000-4000-8000-000000000001',
  (:'workflow_mergin_operation_ids'::jsonb
    ->> 'project:create:migration-project-one')::bigint, false
);
SELECT rockdev.register_mergin_project(
  'migration-project-two', 'test-ce',
  '11000000-0000-4000-8000-000000000002', 'test/project-two',
  'rockdev-qgis-v1', '10000000-0000-4000-8000-000000000001',
  (:'workflow_mergin_operation_ids'::jsonb
    ->> 'project:create:migration-project-two')::bigint, false
);
SELECT rockdev.apply_mergin_project_membership(
  'migration-project-one', '10000000-0000-4000-8000-000000000001',
  101, 'writer', '10000000-0000-4000-8000-000000000001',
  (:'workflow_mergin_operation_ids'::jsonb ->>
    'membership:grant:migration-project-one:10000000-0000-4000-8000-000000000001')::bigint
);
SELECT rockdev.apply_mergin_project_membership(
  'migration-project-two', '10000000-0000-4000-8000-000000000001',
  101, 'writer', '10000000-0000-4000-8000-000000000001',
  (:'workflow_mergin_operation_ids'::jsonb ->>
    'membership:grant:migration-project-two:10000000-0000-4000-8000-000000000001')::bigint
);
SELECT rockdev.finalize_mergin_provisioning_run(
  :workflow_mergin_run_id,
  '10000000-0000-4000-8000-000000000001'
);
SELECT rockdev.activate_mergin_project(
  'migration-project-one', '10000000-0000-4000-8000-000000000001'
);
SELECT rockdev.activate_mergin_project(
  'migration-project-two', '10000000-0000-4000-8000-000000000001'
);

INSERT INTO rockdev.intake_batches (
  id, project_id, project_version, field_schema_version, changeset_sha256,
  version_manifest_sha256,
  mergin_author, actor_user_id, payload, outcome, provenance_kind,
  change_count, applied_count, quarantined_count, finalized_at
) VALUES (
  '20000000-0000-4000-8000-000000000001',
  'migration-project-one',
  0,
  'rockdev-qgis-v1',
  repeat('a', 64),
  repeat('a', 64),
  'unlinked-upstream-project-creator',
  '10000000-0000-4000-8000-000000000001',
  jsonb_build_object(
    'schemaVersion', 1, 'provenanceKind', 'MERGIN_NATIVE_EMPTY_V0',
    'providerNamespace', 'test-ce',
    'upstreamProjectId', '11000000-0000-4000-8000-000000000001',
    'projectPath', 'test/project-one', 'projectVersion', 0,
    'versionManifestSha256', repeat('a', 64),
    'merginAuthor', 'unlinked-upstream-project-creator', 'changes', '[]'::jsonb
  ),
  'APPLIED',
  'MERGIN_NATIVE_EMPTY_V0',
  0,
  0,
  0,
  clock_timestamp()
);

DO $test$
BEGIN
  IF (SELECT last_reconciled_version FROM rockdev.mergin_projects WHERE id = 'migration-project-one') <> 0 THEN
    RAISE EXCEPTION 'project cursor did not advance with the committed intake batch';
  END IF;

  BEGIN
    INSERT INTO rockdev.intake_batches (
      id, project_id, project_version, field_schema_version, changeset_sha256,
      version_manifest_sha256, source_geopackage_path, source_geopackage_size,
      source_geopackage_sha1, source_geopackage_sha256, source_change_kind,
      native_changeset_sha256,
      mergin_author, actor_user_id, payload, outcome, provenance_kind,
      change_count, applied_count, quarantined_count, finalized_at
    ) VALUES (
      '20000000-0000-4000-8000-000000000002',
      'migration-project-one', 2, 'rockdev-qgis-v1', repeat('b', 64),
      repeat('b', 64), 'rockdev.gpkg', 1024,
      repeat('b', 40), repeat('c', 64), 'UPDATED', repeat('d', 64),
      rockdev.mergin_username_for_user('10000000-0000-4000-8000-000000000001'),
      '10000000-0000-4000-8000-000000000001',
      jsonb_build_object(
        'schemaVersion', 1, 'provenanceKind', 'MERGIN_NATIVE_GPKG_V1',
        'providerNamespace', 'test-ce',
        'upstreamProjectId', '11000000-0000-4000-8000-000000000001',
        'projectPath', 'test/project-one', 'projectVersion', 2,
        'versionManifestSha256', repeat('b', 64),
        'fieldSchemaVersion', 'rockdev-qgis-v1',
        'sourceGeoPackagePath', 'rockdev.gpkg',
        'sourceGeoPackageSize', 1024,
        'sourceGeoPackageSha1', repeat('b', 40),
        'sourceGeoPackageSha256', repeat('c', 64),
        'sourceChangeKind', 'UPDATED',
        'nativeChangesetSha256', repeat('d', 64),
        'merginAuthor', rockdev.mergin_username_for_user('10000000-0000-4000-8000-000000000001'),
        'changes', '[]'::jsonb
      ),
      'APPLIED', 'MERGIN_NATIVE_GPKG_V1', 0, 0, 0, clock_timestamp()
    );
    RAISE EXCEPTION 'expected a project version gap';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected a project version gap'
       OR position('Mergin project version gap' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  IF (SELECT last_reconciled_version FROM rockdev.mergin_projects WHERE id = 'migration-project-one') <> 0 THEN
    RAISE EXCEPTION 'rejected version changed the project cursor';
  END IF;
END;
$test$;

INSERT INTO rockdev.development_sites (
  id, name, location, current_state, current_state_version, current_potential,
  source_kind, source_project_id, source_feature_id, current_source_version, created_by
) VALUES
  (
    '40000000-0000-4000-8000-000000000001',
    'Project one site',
    ST_SetSRID(ST_Point(-9.14, 38.72), 4326),
    'SCOUTED', 1, 2, 'MERGIN',
    'migration-project-one', '30000000-0000-4000-8000-000000000001', 0,
    '10000000-0000-4000-8000-000000000001'
  ),
  (
    '40000000-0000-4000-8000-000000000002',
    'Project two site',
    ST_SetSRID(ST_Point(-9.15, 38.73), 4326),
    'POTENTIAL_UNVISITED', 1, NULL, 'MERGIN',
    'migration-project-two', '30000000-0000-4000-8000-000000000001', 0,
    '10000000-0000-4000-8000-000000000001'
  );

INSERT INTO rockdev.site_state_events (
  site_id, event_version, to_state, potential, actor_user_id, intake_batch_id, occurred_at
) VALUES (
  '40000000-0000-4000-8000-000000000001', 1, 'SCOUTED', 2,
  '10000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000001',
  clock_timestamp()
);
INSERT INTO rockdev.scouting_visits (
  site_id, potential, visited_by, visited_at, source_project_id,
  source_feature_id, source_version, intake_batch_id
) VALUES (
  '40000000-0000-4000-8000-000000000001', 2,
  '10000000-0000-4000-8000-000000000001', clock_timestamp(),
  'migration-project-one', '30000000-0000-4000-8000-000000000001', 0,
  '20000000-0000-4000-8000-000000000001'
);

DO $test$
BEGIN
  BEGIN
    INSERT INTO rockdev.site_state_events (
      site_id, event_version, from_state, to_state, potential, transition_reason,
      actor_user_id, intake_batch_id, occurred_at
    ) VALUES (
      '40000000-0000-4000-8000-000000000001', 2,
      'SCOUTED', 'BUSTED', NULL, NULL,
      '10000000-0000-4000-8000-000000000001',
      '20000000-0000-4000-8000-000000000001', clock_timestamp()
    );
    RAISE EXCEPTION 'expected a reasonless transition rejection';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO rockdev.site_state_events (
      site_id, event_version, from_state, to_state, potential, transition_reason,
      actor_user_id, intake_batch_id, occurred_at
    ) VALUES (
      '40000000-0000-4000-8000-000000000001', 2,
      'SCOUTED', 'SCOUTED', 2, 'not a transition',
      '10000000-0000-4000-8000-000000000001',
      '20000000-0000-4000-8000-000000000001', clock_timestamp()
    );
    RAISE EXCEPTION 'expected a same-state transition rejection';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END;
$test$;

INSERT INTO rockdev.quarantined_changes (
  intake_batch_id, operation, entity_kind, feature_id, payload,
  reason_code, reason_detail
) VALUES (
  '20000000-0000-4000-8000-000000000001',
  'DELETE',
  'SITE',
  '30000000-0000-4000-8000-000000000001',
  '{"operation":"DELETE","entityKind":"SITE","featureId":"30000000-0000-4000-8000-000000000001"}',
  'source_delete_requires_curator',
  'Source deletion retained for curator review'
);

DO $test$
BEGIN
  BEGIN
    DELETE FROM rockdev.development_sites
    WHERE id = '40000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'expected accepted site deletion rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected accepted site deletion rejection'
       OR position('records are archived, never deleted' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

INSERT INTO rockdev.boulders (
  id, site_id, name, source_kind, source_project_id, source_feature_id,
  current_source_version, created_by
) VALUES (
  '50000000-0000-4000-8000-000000000001',
  '40000000-0000-4000-8000-000000000001',
  'Migration boulder',
  'MERGIN',
  'migration-project-one',
  '30000000-0000-4000-8000-000000000002',
  0,
  '10000000-0000-4000-8000-000000000001'
);

INSERT INTO rockdev.photo_submissions (
  id, boulder_id, relative_path, submitted_sha256, uploader_user_id,
  source_feature_id, source_version, captured_at, source_kind, source_project_id
) VALUES
  (
    '60000000-0000-4000-8000-000000000001',
    '50000000-0000-4000-8000-000000000001',
    'photos/one.jpg', repeat('7', 64),
    '10000000-0000-4000-8000-000000000001',
    '30000000-0000-4000-8000-000000000003', 0, clock_timestamp(),
    'MERGIN', 'migration-project-one'
  ),
  (
    '60000000-0000-4000-8000-000000000002',
    '50000000-0000-4000-8000-000000000001',
    'photos/two.jpg', repeat('7', 64),
    '10000000-0000-4000-8000-000000000002',
    '30000000-0000-4000-8000-000000000004', 0, clock_timestamp(),
    'MERGIN', 'migration-project-one'
  );
INSERT INTO rockdev.media_blobs (
  id, object_key, sha256, byte_size, mime_type, width, height, verified_at
) VALUES (
  '70000000-0000-4000-8000-000000000001',
  'sha256/77/7777777777777777777777777777777777777777777777777777777777777777',
  repeat('7', 64), 100, 'image/jpeg', 10, 10, clock_timestamp()
);
INSERT INTO rockdev.protected_photos (
  id, submission_id, blob_id, uploader_user_id,
  canonical_pixel_sha256, pixel_decoder_sha256
) VALUES
  (
    '80000000-0000-4000-8000-000000000001',
    '60000000-0000-4000-8000-000000000001',
    '70000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000001', repeat('8', 64), repeat('9', 64)
  ),
  (
    '80000000-0000-4000-8000-000000000002',
    '60000000-0000-4000-8000-000000000002',
    '70000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000002', repeat('8', 64), repeat('9', 64)
  );

SELECT rockdev.start_topo(
  '80000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',
  repeat('8', 64)
) AS drawing_document_id \gset

DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.protected_photos
    WHERE id = '80000000-0000-4000-8000-000000000001'
      AND freeze_state = 'FROZEN'
      AND frozen_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'start_topo did not freeze the protected photo';
  END IF;
  IF (SELECT count(DISTINCT uploader_user_id) FROM rockdev.protected_photos WHERE blob_id = '70000000-0000-4000-8000-000000000001') <> 2 THEN
    RAISE EXCEPTION 'content deduplication transferred upload ownership';
  END IF;
END;
$test$;

INSERT INTO rockdev.topo_lines (
  drawing_document_id, mutation_id, request_sha256,
  label, problem_name, created_by
) VALUES (
  :'drawing_document_id', '91000000-0000-4000-8000-000000000001', repeat('e', 64),
  '1', 'Migration line',
  '10000000-0000-4000-8000-000000000001'
) RETURNING id AS line_id, semantic_layer_id \gset

UPDATE rockdev.drawing_documents
SET state = 'ACTIVE',
    provisioned_at = clock_timestamp(),
    drawpile_session_ulid = '01j5a7b8c9d0e1f2g3h4jkmnpq',
    drawpile_photo_layer_id = 1
WHERE id = :'drawing_document_id';
SELECT expected_admin_description_sha256 AS admin_description_sha256
FROM rockdev.drawing_documents
WHERE id = :'drawing_document_id' \gset
UPDATE rockdev.topo_lines
SET drawpile_layer_id = 2
WHERE id = :'line_id';

INSERT INTO rockdev.drawing_export_jobs (
  id, drawing_document_id, idempotency_key, requested_by
) VALUES (
  '90000000-0000-4000-8000-000000000001', :'drawing_document_id',
  'migration-export-job',
  '10000000-0000-4000-8000-000000000001'
);
INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
VALUES (
  'drawpile.export.freeze', :'drawing_document_id',
  jsonb_build_object('exportJobId', '90000000-0000-4000-8000-000000000001')
) RETURNING id AS export_outbox_id \gset
INSERT INTO rockdev.adapter_command_executions (
  idempotency_key, outbox_id, adapter_key, command_topic,
  aggregate_id, payload_sha256
) VALUES (
  'drawpile-export-cut-migration-test', :'export_outbox_id', 'drawpile',
  'drawpile.export.freeze', :'drawing_document_id', repeat('4', 64)
);
UPDATE rockdev.drawing_documents
SET export_freeze_state = 'FREEZING',
    export_lease_job_id = '90000000-0000-4000-8000-000000000001',
    export_lease_expires_at = clock_timestamp() + interval '5 minutes'
WHERE id = :'drawing_document_id';
UPDATE rockdev.adapter_command_executions
SET state = 'RUNNING', attempts = 1,
    first_attempted_at = clock_timestamp(), last_attempted_at = clock_timestamp()
WHERE idempotency_key = 'drawpile-export-cut-migration-test';
UPDATE rockdev.drawing_export_jobs
SET state = 'RUNNING', started_at = clock_timestamp(),
    adapter_cut_session_ulid = '01j5a7b8c9d0e1f2g3h4jkmnpq',
    adapter_cut_reset_start_id = 0,
    adapter_cut_history_position = 42,
    cut_assigned_at = clock_timestamp(),
    cut_assignment_execution_key = 'drawpile-export-cut-migration-test'
WHERE id = '90000000-0000-4000-8000-000000000001';
UPDATE rockdev.drawing_documents
SET export_freeze_state = 'FROZEN',
    frozen_cut_session_ulid = '01j5a7b8c9d0e1f2g3h4jkmnpq',
    frozen_cut_reset_start_id = 0,
    frozen_cut_history_position = 42
WHERE id = :'drawing_document_id';
UPDATE rockdev.adapter_command_executions
SET state = 'SUCCEEDED', completed_at = clock_timestamp(),
    result_payload = '{"historyIndex":{"sessionUlid":"01j5a7b8c9d0e1f2g3h4jkmnpq","resetStartId":0,"historyPosition":42}}'
WHERE idempotency_key = 'drawpile-export-cut-migration-test';
UPDATE rockdev.drawing_export_jobs
SET state = 'VERIFYING'
WHERE id = '90000000-0000-4000-8000-000000000001';

INSERT INTO rockdev.drawing_export_bundles (
  id, export_job_id, drawing_document_id,
  cut_session_ulid, cut_reset_start_id, cut_history_position,
  manifest, manifest_sha256, bundle_sha256,
  background_blob_sha256, background_pixel_sha256, replayed_background_pixel_sha256,
  raw_history_sha256, filtered_history_sha256,
  denied_message_count, denied_message_audit_sha256,
  annotation_message_count, operator_put_image_count, untrusted_put_image_count,
  photo_drawpile_layer_id, photo_layer_bottom_verified,
  active_line_mapping_verified, route_brush_policy_verified,
  caught_up_index_echo_verified, observed_admin_description_sha256,
  raw_recording_seal_sha256, raw_recording_sealed_at,
  replay_tool_digest_sha256, protocol_digest_sha256,
  acl_verified, replay_verified,
  verifier_service_id, verifier_key_id, verification_signature, verified_at
) VALUES (
  '90000000-0000-4000-8000-000000000002',
  '90000000-0000-4000-8000-000000000001', :'drawing_document_id',
  '01j5a7b8c9d0e1f2g3h4jkmnpq', 0, 42,
  jsonb_build_object(
    'historyIndex', jsonb_build_object(
      'sessionUlid', '01j5a7b8c9d0e1f2g3h4jkmnpq',
      'resetStartId', 0,
      'historyPosition', 42
    ),
    'rawHistorySha256', repeat('1', 64),
    'filteredHistorySha256', repeat('2', 64),
    'backgroundPixelSha256', repeat('8', 64),
    'layers', jsonb_build_array('PHOTO', 'one-line')
  ),
  repeat('a', 64), repeat('b', 64), repeat('7', 64), repeat('8', 64), repeat('8', 64),
  repeat('1', 64), repeat('2', 64), 1, repeat('6', 64),
  0, 1, 0, 1, true, true, true,
  true, :'admin_description_sha256', repeat('5', 64), clock_timestamp(),
  repeat('c', 64), repeat('d', 64), true, true,
  'drawpile-export-verifier', 'migration-key-1', repeat('S', 64), clock_timestamp()
);
INSERT INTO rockdev.drawing_export_artifacts (
  bundle_id, kind, object_key, sha256, byte_size, mime_type
) VALUES
  ('90000000-0000-4000-8000-000000000002', 'RAW_DPREC', 'exports/raw.dprec', repeat('1', 64), 10, 'application/octet-stream'),
  ('90000000-0000-4000-8000-000000000002', 'ACL_FILTERED_DPREC', 'exports/filtered.dprec', repeat('2', 64), 10, 'application/octet-stream'),
  ('90000000-0000-4000-8000-000000000002', 'DENIED_MESSAGE_AUDIT', 'exports/denied.json', repeat('6', 64), 10, 'application/json'),
  ('90000000-0000-4000-8000-000000000002', 'DPCS', 'exports/topo.dpcs', repeat('3', 64), 10, 'application/octet-stream');
INSERT INTO rockdev.drawing_export_line_mappings (
  bundle_id, line_id, semantic_layer_id, drawpile_layer_id
) VALUES (
  '90000000-0000-4000-8000-000000000002', :'line_id', :'semantic_layer_id', 2
);
UPDATE rockdev.drawing_export_jobs
SET state = 'SUCCEEDED', completed_at = clock_timestamp()
WHERE id = '90000000-0000-4000-8000-000000000001';
UPDATE rockdev.drawing_documents
SET export_freeze_state = 'EDITABLE',
    export_lease_job_id = NULL,
    export_lease_expires_at = NULL,
    frozen_cut_session_ulid = NULL,
    frozen_cut_reset_start_id = NULL,
    frozen_cut_history_position = NULL
WHERE id = :'drawing_document_id';

DO $test$
BEGIN
  IF NOT rockdev.export_bundle_is_promotion_usable('90000000-0000-4000-8000-000000000002') THEN
    RAISE EXCEPTION 'verified export bundle was not promotion usable';
  END IF;
END;
$test$;

INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
VALUES (
  'drawpile.session.reset', :'drawing_document_id',
  '{"successor":{"sessionUlid":"01j5a7b8c9d0e1f2g3h4jkmnpq","resetStartId":100,"historyPosition":0}}'
) RETURNING id AS reset_outbox_id \gset
INSERT INTO rockdev.adapter_command_executions (
  idempotency_key, outbox_id, adapter_key, command_topic,
  aggregate_id, payload_sha256, state, attempts,
  first_attempted_at, last_attempted_at, completed_at, result_payload
) VALUES (
  'drawpile-reset-migration-test', :'reset_outbox_id', 'drawpile',
  'drawpile.session.reset', :'drawing_document_id', repeat('0', 64),
  'SUCCEEDED', 1, clock_timestamp(), clock_timestamp(), clock_timestamp(),
  '{"reset":"sealed-predecessor"}'
);
SELECT id AS raw_artifact_id
FROM rockdev.drawing_export_artifacts
WHERE bundle_id = '90000000-0000-4000-8000-000000000002'
  AND kind = 'RAW_DPREC' \gset
INSERT INTO rockdev.drawing_controlled_resets (
  drawing_document_id, predecessor_bundle_id, predecessor_raw_artifact_id,
  predecessor_session_ulid, predecessor_reset_start_id, predecessor_history_position,
  successor_session_ulid, successor_reset_start_id, successor_history_position,
  reset_execution_key
) VALUES (
  :'drawing_document_id',
  '90000000-0000-4000-8000-000000000002', :'raw_artifact_id',
  '01j5a7b8c9d0e1f2g3h4jkmnpq', 0, 42,
  '01j5a7b8c9d0e1f2g3h4jkmnpq', 100, 0,
  'drawpile-reset-migration-test'
);

INSERT INTO rockdev.promotion_snapshots (
  id, site_id, site_aggregate_revision, canonical_payload,
  payload_sha256, created_by, visibility
) SELECT
  'a0000000-0000-4000-8000-000000000001',
  id,
  aggregate_revision,
  '{"schemaVersion":1,"site":"immutable"}',
  repeat('e', 64),
  '10000000-0000-4000-8000-000000000001',
  'MEMBERS'
FROM rockdev.development_sites
WHERE id = '40000000-0000-4000-8000-000000000001';
INSERT INTO rockdev.promotion_snapshot_blobs (snapshot_id, blob_id)
VALUES ('a0000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001');
INSERT INTO rockdev.promotion_snapshot_exports (snapshot_id, drawing_export_bundle_id)
VALUES ('a0000000-0000-4000-8000-000000000001', '90000000-0000-4000-8000-000000000002');
INSERT INTO rockdev.catalog_submissions (snapshot_id, proposal_id, submitted_by)
VALUES (
  'a0000000-0000-4000-8000-000000000001',
  'a0000000-0000-4000-8000-000000000002',
  '10000000-0000-4000-8000-000000000001'
);

DO $test$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'rockdev.catalog_submissions'::regclass
      AND confrelid = 'catalog.publication_proposals'::regclass
  ) THEN
    RAISE EXCEPTION 'Rockdev catalog submission still owns a cross-schema Catalog foreign key';
  END IF;

  BEGIN
    PERFORM rockdev.schedule_media_blob_purge(
      '70000000-0000-4000-8000-000000000001',
      '10000000-0000-4000-8000-000000000001',
      'must remain referenced'
    );
    RAISE EXCEPTION 'expected referenced blob purge rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected referenced blob purge rejection'
       OR position('media blob is still referenced' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    UPDATE rockdev.promotion_snapshots
    SET canonical_payload = '{"tampered":true}'
    WHERE id = 'a0000000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'expected immutable promotion snapshot rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected immutable promotion snapshot rejection'
       OR position('rows are immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

INSERT INTO rockdev.adapter_command_executions (
  idempotency_key, outbox_id, adapter_key, command_topic,
  aggregate_id, payload_sha256
) SELECT
  'drawpile-provision-migration-test', id, 'drawpile', topic, aggregate_id, repeat('f', 64)
FROM rockdev.outbox
WHERE topic = 'drawpile.document.provision'
  AND aggregate_id = :'drawing_document_id';

DO $test$
BEGIN
  IF (SELECT count(*) FROM rockdev.adapter_command_executions WHERE idempotency_key = 'drawpile-provision-migration-test') <> 1 THEN
    RAISE EXCEPTION 'adapter command execution identity was not recorded';
  END IF;
END;
$test$;

ROLLBACK;
