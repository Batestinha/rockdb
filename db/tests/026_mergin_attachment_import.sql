\set ON_ERROR_STOP on

BEGIN;

UPDATE iam.applications SET enabled = true WHERE key = 'rockdev';
INSERT INTO iam.principals (id, kind) VALUES
  ('a6000000-0000-4000-8000-000000000001', 'USER'),
  ('a6000000-0000-4000-8000-000000000002', 'USER');
INSERT INTO iam.users (id, status, display_name) VALUES
  ('a6000000-0000-4000-8000-000000000001', 'ACTIVE', 'Attachment test administrator'),
  ('a6000000-0000-4000-8000-000000000002', 'ACTIVE', 'Attachment test field user');
INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
SELECT 'a6000000-0000-4000-8000-000000000001', role_row.id,
       'db-test-026', 'a6000000-0000-4000-8000-000000000001'
FROM iam.roles AS role_row
WHERE role_row.application_key = 'rockdev' AND role_row.key = 'admin';
INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
SELECT 'a6000000-0000-4000-8000-000000000002', role_row.id,
       'db-test-026', 'a6000000-0000-4000-8000-000000000001'
FROM iam.roles AS role_row
WHERE role_row.application_key = 'rockdev' AND role_row.key = 'viewer';

SELECT run_id AS attachment_run_id, operation_ids AS attachment_operation_ids
FROM pg_temp.prepare_mergin_provisioning_ledger_fixture(
  'attachment-test-provider',
  jsonb_build_object(
    'schemaVersion', 1,
    'providerNamespace', 'attachment-test-provider',
    'merginOrigin', 'https://mergin-test.example.com',
    'workspaceName', 'field',
    'accounts', jsonb_build_array(jsonb_build_object(
      'topomareUserId', 'a6000000-0000-4000-8000-000000000002'::uuid,
      'credentialSecretRef', 'secret://test-only/mergin/attachment-reader',
      'state', 'active', 'disableReason', NULL
    )),
    'projects', jsonb_build_array(jsonb_build_object(
      'localProjectId', 'attachment-test-project',
      'projectName', 'attachment-test-project',
      'fieldSchemaVersion', 'rockdev-field-v1',
      'state', 'active', 'disableReason', NULL,
      'memberships', jsonb_build_array(jsonb_build_object(
        'topomareUserId', 'a6000000-0000-4000-8000-000000000002'::uuid,
        'role', 'writer', 'state', 'active', 'revokeReason', NULL
      ))
    ))
  ),
  'field', 'https://mergin-test.example.com', false,
  'a6000000-0000-4000-8000-000000000001',
  jsonb_build_array(
    jsonb_build_object(
      'operationKey', 'project:create:attachment-test-project',
      'operationType', 'PROJECT_CREATE',
      'intent', jsonb_build_object(
        'schemaVersion', 1,
        'providerNamespace', 'attachment-test-provider',
        'localProjectId', 'attachment-test-project',
        'projectPath', 'field/attachment-test-project',
        'fieldSchemaVersion', 'rockdev-field-v1',
        'creatorUpstreamUserId', 71,
        'desiredState', 'active',
        'compensationReason', 'attachment test project interrupted'
      ),
      'outcome', 'APPLIED',
      'evidence', jsonb_build_object(
        'upstreamProjectId', 'a6100000-0000-4000-8000-000000000001'::uuid,
        'projectPath', 'field/attachment-test-project',
        'creatorUpstreamUserId', 71, 'public', false,
        'version', 'v0', 'fileCount', 0, 'filesSha256', repeat('0', 64)
      )
    ),
    jsonb_build_object(
      'operationKey', 'account:create:a6000000-0000-4000-8000-000000000002',
      'operationType', 'ACCOUNT_CREATE',
      'intent', jsonb_build_object(
        'schemaVersion', 1,
        'providerNamespace', 'attachment-test-provider',
        'topomareUserId', 'a6000000-0000-4000-8000-000000000002'::uuid,
        'merginUsername', 'tm-a6000000000040008000000000000002',
        'email', 'tm-a6000000000040008000000000000002@example.com',
        'credentialSecretRef', 'secret://test-only/mergin/attachment-reader',
        'desiredState', 'active',
        'compensationReason', 'attachment test account interrupted'
      ),
      'outcome', 'APPLIED',
      'evidence', jsonb_build_object(
        'upstreamUserId', 72,
        'merginUsername', 'tm-a6000000000040008000000000000002',
        'email', 'tm-a6000000000040008000000000000002@example.com',
        'active', true, 'isAdmin', false
      )
    ),
    jsonb_build_object(
      'operationKey', 'membership:grant:attachment-test-project:a6000000-0000-4000-8000-000000000002',
      'operationType', 'MEMBERSHIP_GRANT',
      'intent', jsonb_build_object(
        'schemaVersion', 1,
        'providerNamespace', 'attachment-test-provider',
        'localProjectId', 'attachment-test-project',
        'topomareUserId', 'a6000000-0000-4000-8000-000000000002'::uuid,
        'merginUsername', 'tm-a6000000000040008000000000000002',
        'role', 'writer',
        'compensationReason', 'attachment test membership interrupted',
        'retireAccountOnCompensation', true
      ),
      'outcome', 'APPLIED',
      'evidence', jsonb_build_object(
        'upstreamProjectId', 'a6100000-0000-4000-8000-000000000001'::uuid,
        'upstreamUserId', 72,
        'merginUsername', 'tm-a6000000000040008000000000000002',
        'role', 'writer', 'present', true
      )
    )
  )
) \gset

SELECT rockdev.register_mergin_project(
  'attachment-test-project', 'attachment-test-provider',
  'a6100000-0000-4000-8000-000000000001',
  'field/attachment-test-project', 'rockdev-field-v1',
  'a6000000-0000-4000-8000-000000000001',
  (:'attachment_operation_ids'::jsonb
    ->> 'project:create:attachment-test-project')::bigint,
  false
);
SELECT rockdev.apply_mergin_account_projection(
  'a6000000-0000-4000-8000-000000000002',
  'attachment-test-provider', 72,
  'secret://test-only/mergin/attachment-reader',
  'a6000000-0000-4000-8000-000000000001',
  (:'attachment_operation_ids'::jsonb
    ->> 'account:create:a6000000-0000-4000-8000-000000000002')::bigint
);
SELECT rockdev.apply_mergin_project_membership(
  'attachment-test-project',
  'a6000000-0000-4000-8000-000000000002',
  72, 'writer', 'a6000000-0000-4000-8000-000000000001',
  (:'attachment_operation_ids'::jsonb
    ->> 'membership:grant:attachment-test-project:a6000000-0000-4000-8000-000000000002')::bigint
);
SELECT rockdev.finalize_mergin_provisioning_run(
  :attachment_run_id, 'a6000000-0000-4000-8000-000000000001'
);
SELECT rockdev.activate_mergin_project(
  'attachment-test-project', 'a6000000-0000-4000-8000-000000000001'
);

INSERT INTO rockdev.intake_batches (
  id, project_id, project_version, field_schema_version, changeset_sha256,
  version_manifest_sha256, mergin_author, actor_user_id, payload, outcome,
  provenance_kind, change_count, applied_count, quarantined_count, finalized_at
) VALUES (
  'a6200000-0000-4000-8000-000000000000',
  'attachment-test-project', 0, 'rockdev-field-v1', repeat('0', 64),
  repeat('1', 64), 'project-creator',
  'a6000000-0000-4000-8000-000000000001',
  jsonb_build_object(
    'schemaVersion', 1, 'provenanceKind', 'MERGIN_NATIVE_EMPTY_V0',
    'providerNamespace', 'attachment-test-provider',
    'upstreamProjectId', 'a6100000-0000-4000-8000-000000000001',
    'projectPath', 'field/attachment-test-project', 'projectVersion', 0,
    'versionManifestSha256', repeat('1', 64),
    'merginAuthor', 'project-creator', 'changes', '[]'::jsonb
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
  'a6200000-0000-4000-8000-000000000001',
  'attachment-test-project', 1, 'rockdev-field-v1', repeat('2', 64),
  repeat('3', 64), 'rockdev.gpkg', 4096, repeat('4', 40), repeat('5', 64),
  'ADDED', NULL, 'tm-a6000000000040008000000000000002',
  'a6000000-0000-4000-8000-000000000002',
  jsonb_build_object(
    'schemaVersion', 1, 'provenanceKind', 'MERGIN_NATIVE_GPKG_V1',
    'providerNamespace', 'attachment-test-provider',
    'upstreamProjectId', 'a6100000-0000-4000-8000-000000000001',
    'projectPath', 'field/attachment-test-project', 'projectVersion', 1,
    'versionManifestSha256', repeat('3', 64),
    'fieldSchemaVersion', 'rockdev-field-v1',
    'merginAuthor', 'tm-a6000000000040008000000000000002',
    'sourceGeoPackagePath', 'rockdev.gpkg', 'sourceGeoPackageSize', 4096,
    'sourceGeoPackageSha1', repeat('4', 40),
    'sourceGeoPackageSha256', repeat('5', 64),
    'sourceChangeKind', 'ADDED', 'nativeChangesetSha256', NULL,
    'changes', '[]'::jsonb
  ),
  'APPLIED', 'MERGIN_NATIVE_GPKG_V1', 3, 3, 0, clock_timestamp()
);

INSERT INTO rockdev.development_sites (
  id, name, location, current_state, current_state_version,
  source_kind, source_feature_id, current_source_version, created_by,
  source_project_id
) VALUES (
  'a6300000-0000-4000-8000-000000000001', 'Attachment test site',
  ST_SetSRID(ST_MakePoint(-9.1, 38.7), 4326),
  'POTENTIAL_UNVISITED', 1,
  'MERGIN', 'a6310000-0000-4000-8000-000000000001', 1,
  'a6000000-0000-4000-8000-000000000002', 'attachment-test-project'
);
INSERT INTO rockdev.boulders (
  id, site_id, name, source_kind, source_feature_id, current_source_version,
  created_by, source_project_id
) VALUES (
  'a6400000-0000-4000-8000-000000000001',
  'a6300000-0000-4000-8000-000000000001', 'Attachment test boulder',
  'MERGIN', 'a6410000-0000-4000-8000-000000000001', 1,
  'a6000000-0000-4000-8000-000000000002', 'attachment-test-project'
), (
  'a6400000-0000-4000-8000-000000000002',
  'a6300000-0000-4000-8000-000000000001', 'Attachment test alternate boulder',
  'MERGIN', 'a6410000-0000-4000-8000-000000000002', 1,
  'a6000000-0000-4000-8000-000000000002', 'attachment-test-project'
);

INSERT INTO rockdev.photo_submissions (
  id, boulder_id, relative_path, submitted_sha256,
  submitted_byte_size, submitted_mime_type, submitted_width, submitted_height,
  uploader_user_id, source_feature_id, source_version, captured_at,
  source_kind, source_project_id
) VALUES (
  'a6500000-0000-4000-8000-000000000001',
  'a6400000-0000-4000-8000-000000000001',
  'photos/attachment-one.png', NULL, NULL, NULL, NULL, NULL,
  'a6000000-0000-4000-8000-000000000002',
  'a6510000-0000-4000-8000-000000000001', 1,
  '2026-08-19T10:00:00Z', 'MERGIN', 'attachment-test-project'
);

WITH source_payload AS (
  SELECT jsonb_build_object(
    'sourceProjectId', 'attachment-test-project',
    'sourceProjectVersion', 1,
    'change', jsonb_build_object(
      'operation', 'UPSERT', 'entityKind', 'PHOTO_SUBMISSION',
      'featureId', 'a6510000-0000-4000-8000-000000000001'::uuid,
      'payload', jsonb_build_object(
        'boulderFeatureId', 'a6410000-0000-4000-8000-000000000001'::uuid,
        'relativePath', 'photos/attachment-one.png',
        'capturedAt', '2026-08-19T10:00:00Z'
      )
    )
  ) AS value
)
INSERT INTO rockdev.accepted_events (
  intake_batch_id, entity_type, entity_id, event_type, event_version,
  payload, payload_sha256, actor_user_id, occurred_at
)
SELECT 'a6200000-0000-4000-8000-000000000001',
       'photo_submission', 'a6500000-0000-4000-8000-000000000001',
       'mergin.photo_submission.created', 1,
       value, catalog.canonical_json_sha256(value),
       'a6000000-0000-4000-8000-000000000002', '2026-08-19T10:00:00Z'
FROM source_payload
RETURNING id AS attachment_source_event_id \gset

SELECT rockdev.enqueue_mergin_attachment_import(
  'a6500000-0000-4000-8000-000000000001',
  'a6200000-0000-4000-8000-000000000001',
  :attachment_source_event_id
) AS attachment_import_id \gset

SELECT set_config(
  'rockdev_test.attachment_import_id', :'attachment_import_id', true
);
SELECT set_config(
  'rockdev_test.attachment_source_event_id', :'attachment_source_event_id', true
);

DO $test$
DECLARE
  request rockdev.mergin_attachment_imports%ROWTYPE;
BEGIN
  SELECT * INTO STRICT request FROM rockdev.mergin_attachment_imports
  WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid;
  IF request.state <> 'PENDING'
     OR request.id = request.photo_submission_id
     OR request.source_accepted_event_id <>
          current_setting('rockdev_test.attachment_source_event_id')::bigint
     OR request.source_boulder_id <> 'a6400000-0000-4000-8000-000000000001'
     OR request.source_boulder_feature_id <> 'a6410000-0000-4000-8000-000000000001'
     OR request.relative_path <> 'photos/attachment-one.png'
     OR request.submitted_sha256 IS NOT NULL
     OR request.submitted_byte_size IS NOT NULL
     OR request.source_binding ->> 'kind' <>
          'MERGIN_ATTACHMENT_SOURCE_EVENT_ROW_PATH'
     OR request.source_binding_sha256 <>
          catalog.canonical_json_sha256(request.source_binding) THEN
    RAISE EXCEPTION 'nullable-hint source event/row/path binding was not retained';
  END IF;
  IF rockdev.enqueue_mergin_attachment_import(
       request.photo_submission_id, request.source_intake_batch_id,
       request.source_accepted_event_id
     ) <> request.id THEN
    RAISE EXCEPTION 'exact attachment enqueue was not idempotent';
  END IF;
  IF (SELECT count(*) FROM rockdev.outbox
      WHERE topic = 'rockdev.mergin.attachment_import.requested'
        AND aggregate_id = request.id) <> 1 THEN
    RAISE EXCEPTION 'attachment enqueue replay duplicated its outbox declaration';
  END IF;
END;
$test$;

SELECT rockdev.claim_mergin_attachment_import(
  'attachment.test-1', interval '5 minutes'
) AS attachment_claim \gset
SELECT (:'attachment_claim'::jsonb ->> 'leaseToken') AS attachment_lease_token \gset

SELECT set_config(
  'rockdev_test.attachment_lease_token', :'attachment_lease_token', true
);

DO $test$
BEGIN
  BEGIN
    PERFORM rockdev.stage_mergin_attachment_import(
      current_setting('rockdev_test.attachment_import_id')::uuid,
      current_setting('rockdev_test.attachment_lease_token')::uuid,
      jsonb_build_object(
        'schemaVersion', 1, 'versionCreatedAt', 'infinity',
        'manifestFileChangeKind', 'UPDATED',
        'previousManifestFileSha1', repeat('5', 40),
        'manifestFileSha1', repeat('6', 40), 'manifestFileByteSize', 95,
        'observedSha256', repeat('7', 64), 'observedByteSize', 95,
        'mimeType', 'image/png', 'width', 2, 'height', 2,
        'canonicalPixelSha256', repeat('8', 64),
        'pixelDecoderSha256', repeat('9', 64)
      ),
      jsonb_build_object(
        'schemaVersion', 1, 'authority', 'MERGIN_IMPORT',
        'requestId', current_setting('rockdev_test.attachment_import_id')::uuid,
        'sourceBinding', jsonb_build_object(
          'schemaVersion', 1, 'kind', 'MERGIN_ATTACHMENT',
          'providerNamespace', 'attachment-test-provider',
          'upstreamProjectId', 'a6100000-0000-4000-8000-000000000001'::uuid,
          'projectPath', 'field/attachment-test-project', 'projectVersion', 1,
          'versionManifestSha256', repeat('3', 64),
          'relativePath', 'photos/attachment-one.png',
          'manifestFileChangeKind', 'UPDATED',
          'previousManifestFileSha1', repeat('5', 40),
          'manifestFileSha1', repeat('6', 40), 'manifestFileByteSize', 95
        ),
        'expectedSha256', repeat('7', 64), 'expectedByteSize', 95
      )
    );
    RAISE EXCEPTION 'non-finite staged versionCreatedAt was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'non-finite staged versionCreatedAt was accepted'
       OR position('versionCreatedAt' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
  IF EXISTS (
    SELECT 1 FROM rockdev.mergin_attachment_imports AS attachment
    WHERE attachment.id = current_setting('rockdev_test.attachment_import_id')::uuid
      AND attachment.gateway_request IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'invalid staged timestamp mutated durable evidence';
  END IF;
END;
$test$;

DO $test$
DECLARE
  evidence jsonb := jsonb_build_object(
    'schemaVersion', 1,
    'versionCreatedAt', '2026-08-19T09:59:00.000Z',
    'manifestFileChangeKind', 'UPDATED',
    'previousManifestFileSha1', repeat('5', 40),
    'manifestFileSha1', repeat('6', 40), 'manifestFileByteSize', 95,
    'observedSha256', repeat('7', 64), 'observedByteSize', 95,
    'mimeType', 'image/png', 'width', 2, 'height', 2,
    'canonicalPixelSha256', repeat('8', 64),
    'pixelDecoderSha256', repeat('9', 64)
  );
  gateway_request jsonb := jsonb_build_object(
    'schemaVersion', 1, 'authority', 'MERGIN_IMPORT',
    'requestId', current_setting('rockdev_test.attachment_import_id')::uuid,
    'sourceBinding', jsonb_build_object(
      'schemaVersion', 1, 'kind', 'MERGIN_ATTACHMENT',
      'providerNamespace', 'attachment-test-provider',
      'upstreamProjectId', 'a6100000-0000-4000-8000-000000000001'::uuid,
      'projectPath', 'field/attachment-test-project', 'projectVersion', 1,
      'versionManifestSha256', repeat('3', 64),
      'relativePath', 'photos/attachment-one.png',
      'manifestFileChangeKind', 'UPDATED',
      'previousManifestFileSha1', repeat('5', 40),
      'manifestFileSha1', repeat('6', 40), 'manifestFileByteSize', 95
    ),
    'expectedSha256', repeat('7', 64), 'expectedByteSize', 95
  );
  candidate_evidence jsonb;
  candidate_gateway_request jsonb;
BEGIN
  BEGIN
    candidate_evidence := jsonb_set(
      evidence, '{manifestFileChangeKind}', '"UNCHANGED"'::jsonb
    );
    PERFORM rockdev.stage_mergin_attachment_import(
      current_setting('rockdev_test.attachment_import_id')::uuid,
      current_setting('rockdev_test.attachment_lease_token')::uuid,
      candidate_evidence, gateway_request
    );
    RAISE EXCEPTION 'UNCHANGED attachment evidence was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'UNCHANGED attachment evidence was accepted'
       OR position('evidence conflicts with source binding' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    candidate_evidence := jsonb_set(
      evidence, '{previousManifestFileSha1}', 'null'::jsonb
    );
    PERFORM rockdev.stage_mergin_attachment_import(
      current_setting('rockdev_test.attachment_import_id')::uuid,
      current_setting('rockdev_test.attachment_lease_token')::uuid,
      candidate_evidence, gateway_request
    );
    RAISE EXCEPTION 'UPDATED attachment evidence with a null prior SHA1 was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'UPDATED attachment evidence with a null prior SHA1 was accepted'
       OR position('evidence conflicts with source binding' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    candidate_evidence := jsonb_set(
      evidence, '{previousManifestFileSha1}', to_jsonb(repeat('A', 40))
    );
    PERFORM rockdev.stage_mergin_attachment_import(
      current_setting('rockdev_test.attachment_import_id')::uuid,
      current_setting('rockdev_test.attachment_lease_token')::uuid,
      candidate_evidence, gateway_request
    );
    RAISE EXCEPTION 'uppercase prior attachment SHA1 was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'uppercase prior attachment SHA1 was accepted'
       OR position('evidence conflicts with source binding' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  candidate_gateway_request := jsonb_set(
    jsonb_set(
      gateway_request,
      '{sourceBinding,manifestFileChangeKind}',
      '"ADDED"'::jsonb
    ),
    '{sourceBinding,previousManifestFileSha1}',
    'null'::jsonb
  );
  BEGIN
    PERFORM rockdev.stage_mergin_attachment_import(
      current_setting('rockdev_test.attachment_import_id')::uuid,
      current_setting('rockdev_test.attachment_lease_token')::uuid,
      evidence, candidate_gateway_request
    );
    RAISE EXCEPTION 'initial gateway change-kind mismatch was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'initial gateway change-kind mismatch was accepted'
       OR position('gateway request is not the exact derived binding' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  candidate_gateway_request := jsonb_set(
    gateway_request,
    '{sourceBinding,previousManifestFileSha1}',
    to_jsonb(repeat('4', 40))
  );
  BEGIN
    PERFORM rockdev.stage_mergin_attachment_import(
      current_setting('rockdev_test.attachment_import_id')::uuid,
      current_setting('rockdev_test.attachment_lease_token')::uuid,
      evidence, candidate_gateway_request
    );
    RAISE EXCEPTION 'initial gateway prior-SHA1 mismatch was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'initial gateway prior-SHA1 mismatch was accepted'
       OR position('gateway request is not the exact derived binding' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  IF EXISTS (
    SELECT 1 FROM rockdev.mergin_attachment_imports AS attachment
    WHERE attachment.id = current_setting('rockdev_test.attachment_import_id')::uuid
      AND attachment.gateway_request IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'invalid provenance attempts mutated the unstaged request';
  END IF;
END;
$test$;

SELECT rockdev.stage_mergin_attachment_import(
  :'attachment_import_id', :'attachment_lease_token',
  jsonb_build_object(
    'schemaVersion', 1,
    'versionCreatedAt', '2026-08-19T09:59:00.000Z',
    'manifestFileChangeKind', 'ADDED',
    'previousManifestFileSha1', NULL,
    'manifestFileSha1', repeat('6', 40), 'manifestFileByteSize', 95,
    'observedSha256', repeat('7', 64), 'observedByteSize', 95,
    'mimeType', 'image/png', 'width', 2, 'height', 2,
    'canonicalPixelSha256', repeat('8', 64),
    'pixelDecoderSha256', repeat('9', 64)
  ),
  jsonb_build_object(
    'schemaVersion', 1, 'authority', 'MERGIN_IMPORT',
    'requestId', :'attachment_import_id'::uuid,
    'sourceBinding', jsonb_build_object(
      'schemaVersion', 1, 'kind', 'MERGIN_ATTACHMENT',
      'providerNamespace', 'attachment-test-provider',
      'upstreamProjectId', 'a6100000-0000-4000-8000-000000000001'::uuid,
      'projectPath', 'field/attachment-test-project', 'projectVersion', 1,
      'versionManifestSha256', repeat('3', 64),
      'relativePath', 'photos/attachment-one.png',
      'manifestFileChangeKind', 'ADDED',
      'previousManifestFileSha1', NULL,
      'manifestFileSha1', repeat('6', 40), 'manifestFileByteSize', 95
    ),
    'expectedSha256', repeat('7', 64), 'expectedByteSize', 95
  )
);

DO $test$
DECLARE
  request rockdev.mergin_attachment_imports%ROWTYPE;
  exact_evidence jsonb := jsonb_build_object(
    'schemaVersion', 1,
    'versionCreatedAt', '2026-08-19T09:59:00.000Z',
    'manifestFileChangeKind', 'ADDED',
    'previousManifestFileSha1', NULL,
    'manifestFileSha1', repeat('6', 40), 'manifestFileByteSize', 95,
    'observedSha256', repeat('7', 64), 'observedByteSize', 95,
    'mimeType', 'image/png', 'width', 2, 'height', 2,
    'canonicalPixelSha256', repeat('8', 64),
    'pixelDecoderSha256', repeat('9', 64)
  );
  conflicting_evidence jsonb;
  conflicting_gateway_request jsonb;
BEGIN
  SELECT * INTO STRICT request
  FROM rockdev.mergin_attachment_imports
  WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid;
  IF request.manifest_file_change_kind <> 'ADDED'
     OR request.previous_manifest_file_sha1 IS NOT NULL
     OR request.manifest_file_sha1 <> repeat('6', 40)
     OR request.gateway_request -> 'sourceBinding' ->>
          'manifestFileChangeKind' <> 'ADDED'
     OR NOT (request.gateway_request -> 'sourceBinding' ?
          'previousManifestFileSha1')
     OR jsonb_typeof(
          request.gateway_request -> 'sourceBinding' ->
            'previousManifestFileSha1'
        ) IS DISTINCT FROM 'null'
     OR NOT EXISTS (
       SELECT 1
       FROM rockdev.mergin_attachment_import_events AS event
       WHERE event.import_id = request.id
         AND event.event_kind = 'STAGED'
         AND event.detail ->> 'manifestFileChangeKind' = 'ADDED'
         AND event.detail ? 'previousManifestFileSha1'
         AND jsonb_typeof(event.detail -> 'previousManifestFileSha1') = 'null'
     ) THEN
    RAISE EXCEPTION 'ADDED provenance was not persisted with an explicit null prior SHA1';
  END IF;
  IF NOT rockdev.stage_mergin_attachment_import(
    request.id, current_setting('rockdev_test.attachment_lease_token')::uuid,
    exact_evidence,
    request.gateway_request
  ) THEN
    RAISE EXCEPTION 'exact ADDED staged evidence did not replay';
  END IF;

  BEGIN
    PERFORM rockdev.stage_mergin_attachment_import(
      request.id, current_setting('rockdev_test.attachment_lease_token')::uuid,
      exact_evidence - 'previousManifestFileSha1', request.gateway_request
    );
    RAISE EXCEPTION 'staged evidence without the explicit prior-SHA1 key was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'staged evidence without the explicit prior-SHA1 key was accepted'
       OR position('evidence conflicts with source binding' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    conflicting_evidence := exact_evidence || jsonb_build_object(
      'previousManifestFileSha1', repeat('5', 40)
    );
    PERFORM rockdev.stage_mergin_attachment_import(
      request.id, current_setting('rockdev_test.attachment_lease_token')::uuid,
      conflicting_evidence,
      request.gateway_request
    );
    RAISE EXCEPTION 'ADDED evidence with a prior SHA1 was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'ADDED evidence with a prior SHA1 was accepted'
       OR position('evidence conflicts with source binding' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    conflicting_evidence := exact_evidence || jsonb_build_object(
      'manifestFileChangeKind', 'UPDATED',
      'previousManifestFileSha1', repeat('6', 40)
    );
    PERFORM rockdev.stage_mergin_attachment_import(
      request.id, current_setting('rockdev_test.attachment_lease_token')::uuid,
      conflicting_evidence,
      request.gateway_request
    );
    RAISE EXCEPTION 'UPDATED evidence with an unchanged prior SHA1 was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'UPDATED evidence with an unchanged prior SHA1 was accepted'
       OR position('evidence conflicts with source binding' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    conflicting_evidence := exact_evidence || jsonb_build_object(
      'manifestFileChangeKind', 'UPDATED'
    );
    PERFORM rockdev.stage_mergin_attachment_import(
      request.id, current_setting('rockdev_test.attachment_lease_token')::uuid,
      conflicting_evidence,
      request.gateway_request
    );
    RAISE EXCEPTION 'UPDATED evidence with a null prior SHA1 was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'UPDATED evidence with a null prior SHA1 was accepted'
       OR position('evidence conflicts with source binding' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  conflicting_evidence := exact_evidence || jsonb_build_object(
    'manifestFileChangeKind', 'UPDATED',
    'previousManifestFileSha1', repeat('5', 40)
  );
  conflicting_gateway_request := jsonb_set(
    jsonb_set(
      request.gateway_request,
      '{sourceBinding,manifestFileChangeKind}',
      '"UPDATED"'::jsonb
    ),
    '{sourceBinding,previousManifestFileSha1}',
    to_jsonb(repeat('5', 40))
  );
  BEGIN
    PERFORM rockdev.stage_mergin_attachment_import(
      request.id, current_setting('rockdev_test.attachment_lease_token')::uuid,
      conflicting_evidence,
      conflicting_gateway_request
    );
    RAISE EXCEPTION 'changed staged provenance replay was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'changed staged provenance replay was accepted'
       OR position('staged evidence replay conflicts' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  BEGIN
    UPDATE rockdev.mergin_attachment_imports
    SET manifest_file_change_kind = 'UPDATED',
        previous_manifest_file_sha1 = repeat('5', 40)
    WHERE id = request.id;
    RAISE EXCEPTION 'staged provenance columns were rewritten directly';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'staged provenance columns were rewritten directly'
       OR position('staged Mergin attachment evidence is immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

-- Once staging fixes the historical and decoded evidence, attempt 10 must
-- remain reclaimable for exact gateway replay. A fifth transient failure also
-- remains retryable because the PUT may have committed before its response was
-- lost.
UPDATE rockdev.mergin_attachment_imports
SET claim_attempts = 10,
    failure_attempts = 4,
    lease_expires_at = clock_timestamp() - interval '1 second'
WHERE id = :'attachment_import_id';

SELECT rockdev.claim_mergin_attachment_import(
  'attachment.staged-recovery-1', interval '5 minutes'
) AS attachment_staged_recovery_claim \gset
SELECT (:'attachment_staged_recovery_claim'::jsonb ->> 'leaseToken')
  AS attachment_staged_recovery_lease_token \gset

SELECT set_config(
  'rockdev_test.attachment_staged_recovery_claim',
  :'attachment_staged_recovery_claim', true
);

DO $test$
DECLARE
  staged_claim jsonb :=
    current_setting('rockdev_test.attachment_staged_recovery_claim')::jsonb;
  request rockdev.mergin_attachment_imports%ROWTYPE;
BEGIN
  SELECT * INTO STRICT request FROM rockdev.mergin_attachment_imports
  WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid;
  IF (staged_claim ->> 'attempt')::integer <> 10
     OR staged_claim -> 'stagedRequest' IS DISTINCT FROM request.gateway_request
     OR staged_claim -> 'sourceReceipt' <> 'null'::jsonb
     OR staged_claim -> 'promotionIntent' <> 'null'::jsonb
     OR staged_claim -> 'protectedReceipt' <> 'null'::jsonb
     OR staged_claim -> 'promotionRejection' <> 'null'::jsonb
     OR request.claim_attempts <> 10
     OR request.state <> 'PUBLISHING' THEN
    RAISE EXCEPTION 'attempt-10 staged request was not exactly reclaimable';
  END IF;
END;
$test$;

SELECT rockdev.fail_mergin_attachment_import(
  :'attachment_import_id', :'attachment_staged_recovery_lease_token',
  'gateway_unavailable'
);

DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.mergin_attachment_imports
    WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid
      AND state = 'RETRY_WAIT'
      AND failure_attempts = 5
      AND gateway_request IS NOT NULL
      AND source_gateway_receipt IS NULL
      AND quarantine_code IS NULL
      AND terminal_at IS NULL
  ) THEN
    RAISE EXCEPTION 'fifth staged transient failure did not remain retryable';
  END IF;
END;
$test$;

UPDATE rockdev.mergin_attachment_imports
SET next_attempt_at = clock_timestamp() - interval '1 second'
WHERE id = :'attachment_import_id';

SELECT rockdev.claim_mergin_attachment_import(
  'attachment.publish-recovery-1', interval '5 minutes'
) AS attachment_publish_claim \gset
SELECT (:'attachment_publish_claim'::jsonb ->> 'leaseToken')
  AS attachment_publish_lease_token \gset

SELECT set_config(
  'rockdev_test.attachment_publish_claim', :'attachment_publish_claim', true
);
SELECT set_config(
  'rockdev_test.attachment_publish_lease_token',
  :'attachment_publish_lease_token', true
);

DO $test$
DECLARE
  publish_claim jsonb :=
    current_setting('rockdev_test.attachment_publish_claim')::jsonb;
  request rockdev.mergin_attachment_imports%ROWTYPE;
BEGIN
  SELECT * INTO STRICT request FROM rockdev.mergin_attachment_imports
  WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid;
  IF (publish_claim ->> 'attempt')::integer <> 10
     OR publish_claim -> 'stagedRequest' IS DISTINCT FROM request.gateway_request
     OR publish_claim -> 'sourceReceipt' <> 'null'::jsonb
     OR publish_claim -> 'promotionIntent' <> 'null'::jsonb
     OR publish_claim -> 'protectedReceipt' <> 'null'::jsonb
     OR publish_claim -> 'promotionRejection' <> 'null'::jsonb
     OR request.claim_attempts <> 10 THEN
    RAISE EXCEPTION 'staged retry claim consumed an external-work attempt';
  END IF;
END;
$test$;

WITH request AS (
  SELECT * FROM rockdev.mergin_attachment_imports
  WHERE id = :'attachment_import_id'
), receipt_body AS (
  SELECT jsonb_build_object(
    'schemaVersion', 1, 'authority', 'MERGIN_IMPORT',
    'requestId', request.id,
    'requestSha256', request.gateway_request_sha256,
    'sourceBindingSha256',
      catalog.canonical_json_sha256(request.gateway_request -> 'sourceBinding'),
    'object', jsonb_build_object(
      'schemaVersion', 1,
      'objectKey', 'sha256/77/' || repeat('7', 64),
      'sha256', repeat('7', 64), 'byteSize', 95,
      'mimeType', 'image/png', 'width', 2, 'height', 2,
      'canonicalPixelSha256', repeat('8', 64),
      'pixelDecoderSha256', repeat('9', 64),
      'verifiedAt', '2026-08-19T10:00:01.000Z'
    )
  ) AS value
  FROM request
), receipt AS (
  SELECT value || jsonb_build_object(
    'receiptSha256', catalog.canonical_json_sha256(value)
  ) AS value
  FROM receipt_body
)
SELECT value AS attachment_source_receipt FROM receipt \gset

SELECT set_config(
  'rockdev_test.attachment_source_receipt', :'attachment_source_receipt', true
);

DO $test$
DECLARE
  invalid_body jsonb;
  invalid_receipt jsonb;
BEGIN
  invalid_body := jsonb_set(
    current_setting('rockdev_test.attachment_source_receipt')::jsonb -
      'receiptSha256',
    '{object,verifiedAt}', '"infinity"'::jsonb
  );
  invalid_receipt := invalid_body || jsonb_build_object(
    'receiptSha256', catalog.canonical_json_sha256(invalid_body)
  );
  BEGIN
    PERFORM rockdev.bind_mergin_attachment_source_receipt(
      current_setting('rockdev_test.attachment_import_id')::uuid,
      current_setting('rockdev_test.attachment_publish_lease_token')::uuid,
      invalid_receipt
    );
    RAISE EXCEPTION 'non-finite source verifiedAt was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'non-finite source verifiedAt was accepted'
       OR position('verifiedAt' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

SELECT rockdev.bind_mergin_attachment_source_receipt(
  :'attachment_import_id', :'attachment_publish_lease_token',
  :'attachment_source_receipt'::jsonb
);

DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.mergin_attachment_imports
    WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid
      AND state = 'PUBLISHING'
      AND source_gateway_receipt IS NOT NULL
      AND promotion_intent IS NULL
      AND protected_gateway_receipt IS NULL
      AND completed_at IS NULL
  ) OR EXISTS (
    SELECT 1 FROM rockdev.protected_photos
    WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid
  ) THEN
    RAISE EXCEPTION 'stable source receipt was not durably bound before promotion intent';
  END IF;
END;
$test$;

SELECT rockdev.begin_mergin_attachment_promotion(
  :'attachment_import_id', :'attachment_publish_lease_token'
) AS attachment_promotion_intent \gset

SELECT set_config(
  'rockdev_test.attachment_promotion_intent', :'attachment_promotion_intent', true
);

DO $test$
DECLARE
  request rockdev.mergin_attachment_imports%ROWTYPE;
BEGIN
  SELECT * INTO STRICT request FROM rockdev.mergin_attachment_imports
  WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid;
  IF request.promotion_intent IS DISTINCT FROM
       current_setting('rockdev_test.attachment_promotion_intent')::jsonb
     OR request.promotion_intent_sha256 IS DISTINCT FROM
       catalog.canonical_json_sha256(
         current_setting('rockdev_test.attachment_promotion_intent')::jsonb
       )
     OR request.protected_gateway_receipt IS NOT NULL
     OR request.promotion_rejection IS NOT NULL THEN
    RAISE EXCEPTION 'promotion intent was not durably bound before gateway effect';
  END IF;
END;
$test$;

WITH request AS (
  SELECT * FROM rockdev.mergin_attachment_imports
  WHERE id = :'attachment_import_id'
), receipt_body AS (
  SELECT jsonb_build_object(
    'schemaVersion', 1,
    'authority', 'MERGIN_PROTECTED_PROMOTION',
    'outcome', 'PROMOTED',
    'requestId', request.id,
    'promotionIntentSha256', request.promotion_intent_sha256,
    'sourceRequestSha256', request.gateway_request_sha256,
    'sourceBindingSha256',
      catalog.canonical_json_sha256(request.gateway_request -> 'sourceBinding'),
    'sourceReceiptSha256', request.source_gateway_receipt_sha256,
    'object', jsonb_build_object(
      'schemaVersion', 1,
      'objectKey', 'sha256/77/' || repeat('7', 64),
      'sha256', repeat('7', 64), 'byteSize', 95,
      'mimeType', 'image/png', 'width', 2, 'height', 2,
      'canonicalPixelSha256', repeat('8', 64),
      'pixelDecoderSha256', repeat('a', 64),
      'verifiedAt', '2026-08-19T09:58:00.000Z'
    )
  ) AS value
  FROM request
), receipt AS (
  SELECT value || jsonb_build_object(
    'receiptSha256', catalog.canonical_json_sha256(value)
  ) AS value
  FROM receipt_body
)
SELECT value AS attachment_protected_receipt FROM receipt \gset

SELECT set_config(
  'rockdev_test.attachment_protected_receipt',
  :'attachment_protected_receipt', true
);

DO $test$
DECLARE
  valid_receipt jsonb :=
    current_setting('rockdev_test.attachment_protected_receipt')::jsonb;
  malformed_body jsonb;
  malformed_receipt jsonb;
BEGIN
  malformed_body := jsonb_set(
    (valid_receipt - 'receiptSha256') #- '{object,verifiedAt}',
    '{object,foo}', '"gateway-shape-bypass"'::jsonb, true
  );
  malformed_receipt := malformed_body || jsonb_build_object(
    'receiptSha256', catalog.canonical_json_sha256(malformed_body)
  );
  BEGIN
    PERFORM rockdev.bind_mergin_attachment_protected_receipt(
      current_setting('rockdev_test.attachment_import_id')::uuid,
      current_setting('rockdev_test.attachment_publish_lease_token')::uuid,
      malformed_receipt
    );
    RAISE EXCEPTION 'missing protected receipt field was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'missing protected receipt field was accepted'
       OR position('protected receipt verifiedAt is invalid' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
  IF EXISTS (
    SELECT 1 FROM rockdev.mergin_attachment_imports
    WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid
      AND protected_gateway_receipt IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'malformed protected receipt mutated durable state';
  END IF;
END;
$test$;

SELECT rockdev.bind_mergin_attachment_protected_receipt(
  :'attachment_import_id', :'attachment_publish_lease_token',
  :'attachment_protected_receipt'::jsonb
);

DO $test$
DECLARE
  before_row jsonb;
  after_row jsonb;
  before_event_count bigint;
  after_event_count bigint;
  quarantine_code rockdev.mergin_attachment_quarantine_code;
BEGIN
  SELECT to_jsonb(request) INTO STRICT before_row
  FROM rockdev.mergin_attachment_imports AS request
  WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid;
  SELECT count(*) INTO before_event_count
  FROM rockdev.mergin_attachment_import_events
  WHERE import_id = current_setting('rockdev_test.attachment_import_id')::uuid;

  BEGIN
    PERFORM rockdev.fail_mergin_attachment_import(
      current_setting('rockdev_test.attachment_import_id')::uuid,
      current_setting('rockdev_test.attachment_publish_lease_token')::uuid,
      'gateway_unavailable'
    );
    RAISE EXCEPTION 'receipt-bound failure regression was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'receipt-bound failure regression was accepted'
       OR position('cannot regress to failure' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  FOREACH quarantine_code IN ARRAY ARRAY[
    'historical_identity_mismatch', 'historical_attachment_missing',
    'manifest_integrity_failure', 'attachment_too_large',
    'image_decode_rejected', 'declared_hint_mismatch',
    'gateway_binding_rejected'
  ]::rockdev.mergin_attachment_quarantine_code[] LOOP
    BEGIN
      PERFORM rockdev.quarantine_mergin_attachment_import(
        current_setting('rockdev_test.attachment_import_id')::uuid,
        current_setting('rockdev_test.attachment_publish_lease_token')::uuid,
        quarantine_code,
        jsonb_build_object('schemaVersion', 1, 'test', quarantine_code)
      );
      RAISE EXCEPTION 'receipt-bound quarantine regression was accepted';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM = 'receipt-bound quarantine regression was accepted'
         OR position('cannot regress to quarantine' IN SQLERRM) = 0 THEN
        RAISE;
      END IF;
    END;
  END LOOP;

  SELECT to_jsonb(request) INTO STRICT after_row
  FROM rockdev.mergin_attachment_imports AS request
  WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid;
  SELECT count(*) INTO after_event_count
  FROM rockdev.mergin_attachment_import_events
  WHERE import_id = current_setting('rockdev_test.attachment_import_id')::uuid;
  IF after_row IS DISTINCT FROM before_row
     OR after_event_count <> before_event_count THEN
    RAISE EXCEPTION 'receipt-bound regression attempts mutated durable state';
  END IF;
END;
$test$;

-- Same-digest blob reuse must classify every reviewed non-cancelled cleanup
-- state before the protected-photo trigger can turn it into a perpetual
-- exception/reclaim loop.
INSERT INTO rockdev.media_blobs (
  id, object_key, sha256, byte_size, mime_type, width, height, verified_at
) VALUES (
  'a6600000-0000-4000-8000-000000000001',
  'sha256/77/' || repeat('7', 64), repeat('7', 64), 95,
  'image/png', 2, 2, '2026-08-19T09:58:00.000Z'
);

DO $test$
DECLARE
  cleanup_state rockdev.media_cleanup_state;
BEGIN
  FOREACH cleanup_state IN ARRAY ARRAY[
    'APPROVED', 'CLAIMED', 'RECONCILIATION_REQUIRED',
    'COMPLETED', 'INTEGRITY_INCIDENT'
  ]::rockdev.media_cleanup_state[] LOOP
    BEGIN
      INSERT INTO rockdev.media_cleanup_requests (
        id, target_kind, blob_id, storage_key,
        expected_sha256, expected_byte_size, expected_mime_type,
        expected_width, expected_height, expected_verified_at,
        target_binding_sha256, state, requested_by, request_reason,
        minimum_retention, reviewed_by, reviewed_at, review_reason,
        review_retention, review_request_sha256, not_before,
        active_lease_token, active_worker_instance_id, lease_expires_at,
        reconciliation_code, reconciliation_required_at,
        completed_at, completion_lease_token, completion_disposition,
        completion_receipt, completion_receipt_sha256
      ) VALUES (
        gen_random_uuid(), 'PROTECTED_OBJECT',
        'a6600000-0000-4000-8000-000000000001',
        'sha256/77/' || repeat('7', 64), repeat('7', 64), 95,
        'image/png', 2, 2, '2026-08-19T09:58:00.000Z',
        rockdev.compute_media_cleanup_target_binding_sha256(
          'PROTECTED_OBJECT',
          'a6600000-0000-4000-8000-000000000001',
          'sha256/77/' || repeat('7', 64), repeat('7', 64), 95,
          'image/png', 2, 2, '2026-08-19T09:58:00.000Z',
          NULL, NULL, NULL, NULL
        ), cleanup_state,
        'a6000000-0000-4000-8000-000000000002',
        'completion conflict regression', interval '30 days',
        'a6000000-0000-4000-8000-000000000001', clock_timestamp(),
        'reviewed cleanup', interval '30 days', repeat('e', 64),
        clock_timestamp() - interval '1 second',
        CASE WHEN cleanup_state = 'CLAIMED'
          THEN gen_random_uuid() ELSE NULL END,
        CASE WHEN cleanup_state = 'CLAIMED'
          THEN 'a6700000-0000-4000-8000-000000000001'::uuid ELSE NULL END,
        CASE WHEN cleanup_state = 'CLAIMED'
          THEN clock_timestamp() + interval '5 minutes' ELSE NULL END,
        CASE WHEN cleanup_state = 'RECONCILIATION_REQUIRED'
          THEN 'MAX_FAILURE_ATTEMPTS'::rockdev.media_cleanup_reconciliation_code
          ELSE NULL END,
        CASE WHEN cleanup_state = 'RECONCILIATION_REQUIRED'
          THEN clock_timestamp() ELSE NULL END,
        CASE WHEN cleanup_state IN ('COMPLETED', 'INTEGRITY_INCIDENT')
          THEN clock_timestamp() ELSE NULL END,
        CASE WHEN cleanup_state IN ('COMPLETED', 'INTEGRITY_INCIDENT')
          THEN gen_random_uuid() ELSE NULL END,
        CASE cleanup_state
          WHEN 'COMPLETED' THEN 'ON_TIME'::rockdev.media_cleanup_completion_disposition
          WHEN 'INTEGRITY_INCIDENT' THEN
            'INTEGRITY_INCIDENT'::rockdev.media_cleanup_completion_disposition
          ELSE NULL
        END,
        CASE WHEN cleanup_state IN ('COMPLETED', 'INTEGRITY_INCIDENT')
          THEN jsonb_build_object('outcome', 'DELETED') ELSE NULL END,
        CASE WHEN cleanup_state IN ('COMPLETED', 'INTEGRITY_INCIDENT')
          THEN repeat('f', 64) ELSE NULL END
      );

      PERFORM rockdev.resolve_mergin_attachment_import(
        current_setting('rockdev_test.attachment_import_id')::uuid,
        current_setting('rockdev_test.attachment_publish_lease_token')::uuid
      );
      IF NOT EXISTS (
        SELECT 1 FROM rockdev.mergin_attachment_imports
        WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid
          AND state = 'QUARANTINED'
          AND quarantine_code = 'storage_binding_conflict'
      ) OR EXISTS (
        SELECT 1 FROM rockdev.protected_photos
        WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid
      ) THEN
        RAISE EXCEPTION 'reviewed cleanup state % was not terminally classified',
          cleanup_state;
      END IF;
      RAISE EXCEPTION 'rollback reviewed cleanup completion probe';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM <> 'rollback reviewed cleanup completion probe' THEN
        RAISE;
      END IF;
    END;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM rockdev.mergin_attachment_imports
    WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid
      AND state = 'PUBLISHING'
      AND protected_gateway_receipt IS NOT NULL
  ) OR EXISTS (
    SELECT 1 FROM rockdev.protected_photos
    WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid
  ) THEN
    RAISE EXCEPTION 'cleanup-state probes did not roll back exactly';
  END IF;
END;
$test$;

-- Once the source is stale, an exact unpurged reviewed cleanup owns the same
-- protected blob. Resolution records the real blob/cleanup checkpoint and
-- must not invent a second cleanup request or quarantine the stale source.
DO $test$
DECLARE
  cleanup_state rockdev.media_cleanup_state;
  cleanup_id uuid;
  cleanup_binding text := rockdev.compute_media_cleanup_target_binding_sha256(
    'PROTECTED_OBJECT', 'a6600000-0000-4000-8000-000000000001',
    'sha256/77/' || repeat('7', 64), repeat('7', 64), 95,
    'image/png', 2, 2, '2026-08-19T09:58:00.000Z',
    NULL, NULL, NULL, NULL
  );
BEGIN
  FOREACH cleanup_state IN ARRAY ARRAY[
    'APPROVED', 'CLAIMED', 'RECONCILIATION_REQUIRED'
  ]::rockdev.media_cleanup_state[] LOOP
    BEGIN
      UPDATE rockdev.photo_submissions
      SET boulder_id = 'a6400000-0000-4000-8000-000000000002'
      WHERE id = 'a6500000-0000-4000-8000-000000000001';
      cleanup_id := gen_random_uuid();
      INSERT INTO rockdev.media_cleanup_requests (
        id, target_kind, blob_id, storage_key,
        expected_sha256, expected_byte_size, expected_mime_type,
        expected_width, expected_height, expected_verified_at,
        target_binding_sha256, state, requested_by, request_reason,
        minimum_retention, reviewed_by, reviewed_at, review_reason,
        review_retention, review_request_sha256, not_before, attempts,
        active_lease_token, active_worker_instance_id, lease_expires_at,
        reconciliation_code, reconciliation_required_at
      ) VALUES (
        cleanup_id, 'PROTECTED_OBJECT',
        'a6600000-0000-4000-8000-000000000001',
        'sha256/77/' || repeat('7', 64), repeat('7', 64), 95,
        'image/png', 2, 2, '2026-08-19T09:58:00.000Z',
        cleanup_binding, cleanup_state,
        'a6000000-0000-4000-8000-000000000002',
        'stale reviewed cleanup matrix', interval '30 days',
        'a6000000-0000-4000-8000-000000000001', clock_timestamp(),
        'independent reviewed cleanup', interval '30 days', repeat('e', 64),
        clock_timestamp() - interval '1 second', 1,
        CASE WHEN cleanup_state = 'CLAIMED'
          THEN gen_random_uuid() ELSE NULL END,
        CASE WHEN cleanup_state = 'CLAIMED'
          THEN 'a6700000-0000-4000-8000-000000000001'::uuid ELSE NULL END,
        CASE WHEN cleanup_state = 'CLAIMED'
          THEN clock_timestamp() + interval '5 minutes' ELSE NULL END,
        CASE WHEN cleanup_state = 'RECONCILIATION_REQUIRED'
          THEN 'MAX_FAILURE_ATTEMPTS'::rockdev.media_cleanup_reconciliation_code
          ELSE NULL END,
        CASE WHEN cleanup_state = 'RECONCILIATION_REQUIRED'
          THEN clock_timestamp() ELSE NULL END
      );

      PERFORM rockdev.resolve_mergin_attachment_import(
        current_setting('rockdev_test.attachment_import_id')::uuid,
        current_setting('rockdev_test.attachment_publish_lease_token')::uuid
      );
      IF NOT EXISTS (
        SELECT 1 FROM rockdev.mergin_attachment_imports
        WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid
          AND state = 'STALE'
          AND quarantine_code IS NULL
          AND terminal_evidence ->> 'cleanupRequestId' = cleanup_id::text
          AND terminal_evidence ->> 'cleanupTargetBindingSha256' = cleanup_binding
      ) OR EXISTS (
        SELECT 1 FROM rockdev.media_cleanup_requests
        WHERE blob_id = 'a6600000-0000-4000-8000-000000000001'
          AND id <> cleanup_id AND state <> 'CANCELLED'
      ) THEN
        RAISE EXCEPTION 'stale exact cleanup state % was misclassified', cleanup_state;
      END IF;
      RAISE EXCEPTION 'rollback stale reviewed cleanup probe';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM <> 'rollback stale reviewed cleanup probe' THEN
        RAISE;
      END IF;
    END;
  END LOOP;
END;
$test$;

-- A purged digest can be reported STALE only when the terminal cleanup is an
-- internally complete continuation of this exact object binding. The same
-- cleanup remains a storage conflict while the source is current.
DO $test$
DECLARE
  cleanup_state rockdev.media_cleanup_state;
  source_stale boolean;
  cleanup_id uuid;
  cleanup_lease uuid;
  cleanup_binding text := rockdev.compute_media_cleanup_target_binding_sha256(
    'PROTECTED_OBJECT', 'a6600000-0000-4000-8000-000000000001',
    'sha256/77/' || repeat('7', 64), repeat('7', 64), 95,
    'image/png', 2, 2, '2026-08-19T09:58:00.000Z',
    NULL, NULL, NULL, NULL
  );
  cleanup_receipt jsonb;
  approval_detail jsonb;
  terminal_time timestamptz := '2026-08-19T10:05:00.000Z';
BEGIN
  FOREACH cleanup_state IN ARRAY ARRAY[
    'COMPLETED', 'INTEGRITY_INCIDENT'
  ]::rockdev.media_cleanup_state[] LOOP
    FOREACH source_stale IN ARRAY ARRAY[false, true] LOOP
      BEGIN
        IF source_stale THEN
          UPDATE rockdev.photo_submissions
          SET boulder_id = 'a6400000-0000-4000-8000-000000000002'
          WHERE id = 'a6500000-0000-4000-8000-000000000001';
        END IF;
        cleanup_id := gen_random_uuid();
        cleanup_lease := gen_random_uuid();
        cleanup_receipt := jsonb_build_object(
          'schemaVersion', 1,
          'cleanupRequestId', cleanup_id,
          'leaseToken', cleanup_lease,
          'workerInstanceId', 'a6700000-0000-4000-8000-000000000002'::uuid,
          'targetBindingSha256', cleanup_binding,
          'targetKind', 'PROTECTED_OBJECT',
          'storageKey', 'sha256/77/' || repeat('7', 64),
          'sha256', repeat('7', 64),
          'byteSize', 95,
          'outcome', 'DELETED',
          'preparedAt', '2026-08-19T10:04:58.000Z',
          'completedAt', '2026-08-19T10:04:59.000Z'
        );
        INSERT INTO rockdev.media_cleanup_requests (
          id, target_kind, blob_id, storage_key,
          expected_sha256, expected_byte_size, expected_mime_type,
          expected_width, expected_height, expected_verified_at,
          target_binding_sha256, state, requested_by, request_reason,
          minimum_retention, reviewed_by, reviewed_at, review_reason,
          review_retention, review_request_sha256, not_before, attempts,
          completed_at, completion_lease_token, completion_disposition,
          completion_receipt, completion_receipt_sha256
        ) VALUES (
          cleanup_id, 'PROTECTED_OBJECT',
          'a6600000-0000-4000-8000-000000000001',
          'sha256/77/' || repeat('7', 64), repeat('7', 64), 95,
          'image/png', 2, 2, '2026-08-19T09:58:00.000Z',
          cleanup_binding, cleanup_state,
          'a6000000-0000-4000-8000-000000000002',
          'terminal cleanup matrix', interval '30 days',
          'a6000000-0000-4000-8000-000000000001',
          '2026-08-19T10:00:00.000Z', 'independent reviewed cleanup',
          interval '30 days', repeat('e', 64),
          '2026-08-19T10:04:00.000Z', 1,
          terminal_time, cleanup_lease,
          CASE cleanup_state
            WHEN 'COMPLETED' THEN
              'ON_TIME'::rockdev.media_cleanup_completion_disposition
            ELSE 'INTEGRITY_INCIDENT'::rockdev.media_cleanup_completion_disposition
          END,
          cleanup_receipt,
          encode(public.digest(convert_to(cleanup_receipt::text, 'UTF8'), 'sha256'), 'hex')
        );
        approval_detail := jsonb_build_object(
          'schemaVersion', 1,
          'cleanupRequestId', cleanup_id,
          'reviewRequestSha256', repeat('e', 64),
          'targetBindingSha256', cleanup_binding
        );
        PERFORM rockdev.record_media_cleanup_evidence(
          cleanup_id, 'APPROVED',
          'a6000000-0000-4000-8000-000000000001', NULL,
          NULL, NULL, approval_detail
        );
        PERFORM rockdev.record_media_cleanup_evidence(
          cleanup_id, 'CLAIMED', NULL, 'media-retention-worker',
          'a6700000-0000-4000-8000-000000000002', cleanup_lease,
          jsonb_build_object(
            'schemaVersion', 1, 'cleanupRequestId', cleanup_id,
            'targetBindingSha256', cleanup_binding,
            'workerInstanceId', 'a6700000-0000-4000-8000-000000000002',
            'leaseToken', cleanup_lease
          )
        );
        UPDATE rockdev.media_blobs
        SET purged_at = terminal_time
        WHERE id = 'a6600000-0000-4000-8000-000000000001';

        PERFORM rockdev.resolve_mergin_attachment_import(
          current_setting('rockdev_test.attachment_import_id')::uuid,
          current_setting('rockdev_test.attachment_publish_lease_token')::uuid
        );
        IF source_stale THEN
          IF NOT EXISTS (
            SELECT 1 FROM rockdev.mergin_attachment_imports
            WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid
              AND state = 'STALE'
              AND quarantine_code IS NULL
              AND terminal_evidence ->> 'cleanupRequestId' = cleanup_id::text
          ) THEN
            RAISE EXCEPTION 'exact terminal cleanup % was not retained by stale resolution',
              cleanup_state;
          END IF;
        ELSIF NOT EXISTS (
          SELECT 1 FROM rockdev.mergin_attachment_imports
          WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid
            AND state = 'QUARANTINED'
            AND quarantine_code = 'storage_binding_conflict'
        ) THEN
          RAISE EXCEPTION 'current source accepted terminal cleanup %', cleanup_state;
        END IF;
        RAISE EXCEPTION 'rollback exact terminal cleanup probe';
      EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'rollback exact terminal cleanup probe' THEN
          RAISE;
        END IF;
      END;
    END LOOP;
  END LOOP;
END;
$test$;

-- A privileged-but-incomplete legacy terminal row is insufficient: the blob
-- may carry purged_at through the old trigger contract, but stale resolution
-- must quarantine rather than treating the deletion as audited evidence.
DO $test$
DECLARE
  cleanup_id uuid := gen_random_uuid();
  cleanup_lease uuid := gen_random_uuid();
  cleanup_binding text := rockdev.compute_media_cleanup_target_binding_sha256(
    'PROTECTED_OBJECT', 'a6600000-0000-4000-8000-000000000001',
    'sha256/77/' || repeat('7', 64), repeat('7', 64), 95,
    'image/png', 2, 2, '2026-08-19T09:58:00.000Z',
    NULL, NULL, NULL, NULL
  );
  cleanup_receipt jsonb;
  terminal_time timestamptz := '2026-08-19T10:06:00.000Z';
BEGIN
  UPDATE rockdev.photo_submissions
  SET boulder_id = 'a6400000-0000-4000-8000-000000000002'
  WHERE id = 'a6500000-0000-4000-8000-000000000001';
  cleanup_receipt := jsonb_build_object('outcome', 'DELETED');
  INSERT INTO rockdev.media_cleanup_requests (
    id, target_kind, blob_id, storage_key,
    expected_sha256, expected_byte_size, expected_mime_type,
    expected_width, expected_height, expected_verified_at,
    target_binding_sha256, state, requested_by, request_reason,
    minimum_retention, reviewed_by, reviewed_at, review_reason,
    review_retention, review_request_sha256, not_before, attempts,
    completed_at, completion_lease_token, completion_disposition,
    completion_receipt, completion_receipt_sha256
  ) VALUES (
    cleanup_id, 'PROTECTED_OBJECT',
    'a6600000-0000-4000-8000-000000000001',
    'sha256/77/' || repeat('7', 64), repeat('7', 64), 95,
    'image/png', 2, 2, '2026-08-19T09:58:00.000Z',
    cleanup_binding, 'COMPLETED',
    'a6000000-0000-4000-8000-000000000002',
    'incomplete terminal cleanup matrix', interval '30 days',
    'a6000000-0000-4000-8000-000000000001', clock_timestamp(),
    'independent reviewed cleanup', interval '30 days', repeat('e', 64),
    clock_timestamp() - interval '1 second', 1,
    terminal_time, cleanup_lease, 'ON_TIME', cleanup_receipt,
    encode(public.digest(convert_to(cleanup_receipt::text, 'UTF8'), 'sha256'), 'hex')
  );
  UPDATE rockdev.media_blobs SET purged_at = terminal_time
  WHERE id = 'a6600000-0000-4000-8000-000000000001';
  PERFORM rockdev.resolve_mergin_attachment_import(
    current_setting('rockdev_test.attachment_import_id')::uuid,
    current_setting('rockdev_test.attachment_publish_lease_token')::uuid
  );
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.mergin_attachment_imports
    WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid
      AND state = 'QUARANTINED'
      AND quarantine_code = 'storage_binding_conflict'
  ) THEN
    RAISE EXCEPTION 'incomplete purged cleanup was not quarantined';
  END IF;
  RAISE EXCEPTION 'rollback incomplete terminal cleanup probe';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> 'rollback incomplete terminal cleanup probe' THEN
    RAISE;
  END IF;
END;
$test$;

-- Simulate a crash after the receipt checkpoint on the last permitted
-- external-work attempt. Reclaim must return the exact bound receipt without
-- consuming attempt 11, so the worker can perform DB-only completion.
UPDATE rockdev.mergin_attachment_imports
SET claim_attempts = 10,
    lease_expires_at = clock_timestamp() - interval '1 second'
WHERE id = :'attachment_import_id';

SELECT rockdev.claim_mergin_attachment_import(
  'attachment.completion-1', interval '5 minutes'
) AS attachment_completion_claim \gset
SELECT (:'attachment_completion_claim'::jsonb ->> 'leaseToken')
  AS attachment_completion_lease_token \gset

SELECT set_config(
  'rockdev_test.attachment_completion_claim', :'attachment_completion_claim', true
);
SELECT set_config(
  'rockdev_test.attachment_completion_lease_token',
  :'attachment_completion_lease_token', true
);

DO $test$
DECLARE
  completion_claim jsonb :=
    current_setting('rockdev_test.attachment_completion_claim')::jsonb;
  request rockdev.mergin_attachment_imports%ROWTYPE;
BEGIN
  SELECT * INTO STRICT request FROM rockdev.mergin_attachment_imports
  WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid;
  IF completion_claim -> 'sourceReceipt' IS DISTINCT FROM request.source_gateway_receipt
     OR completion_claim -> 'stagedRequest' IS DISTINCT FROM request.gateway_request
     OR completion_claim -> 'promotionIntent' IS DISTINCT FROM request.promotion_intent
     OR completion_claim -> 'protectedReceipt' IS DISTINCT FROM
          request.protected_gateway_receipt
     OR completion_claim -> 'promotionRejection' <> 'null'::jsonb
     OR completion_claim ->> 'workerInstanceId' <> 'attachment.completion-1'
     OR (completion_claim ->> 'attempt')::integer <> 10
     OR request.claim_attempts <> 10
     OR request.active_lease_token IS DISTINCT FROM
          current_setting(
            'rockdev_test.attachment_completion_lease_token'
          )::uuid
     OR request.state <> 'PUBLISHING' THEN
    RAISE EXCEPTION 'receipt-bound attempt-10 completion claim was not exact';
  END IF;
END;
$test$;

DO $test$
BEGIN
  BEGIN
    PERFORM rockdev.resolve_mergin_attachment_import(
      current_setting('rockdev_test.attachment_import_id')::uuid,
      current_setting('rockdev_test.attachment_publish_lease_token')::uuid
    );
    RAISE EXCEPTION 'stale pre-reclaim completion lease was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'stale pre-reclaim completion lease was accepted'
       OR position('requires one durable promotion outcome' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

SELECT rockdev.resolve_mergin_attachment_import(
  :'attachment_import_id', :'attachment_completion_lease_token'
);
SELECT rockdev.resolve_mergin_attachment_import(
  :'attachment_import_id', :'attachment_completion_lease_token'
);

DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.mergin_attachment_imports AS request
    JOIN rockdev.protected_photos AS photo ON photo.id = request.id
    JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
    WHERE request.id = current_setting('rockdev_test.attachment_import_id')::uuid
      AND request.state = 'COMPLETED'
      AND photo.submission_id = request.photo_submission_id
      AND photo.canonical_pixel_sha256 = repeat('8', 64)
      AND photo.pixel_decoder_sha256 = repeat('a', 64)
      AND blob.sha256 = repeat('7', 64)
      AND blob.object_key = 'sha256/77/' || repeat('7', 64)
      AND blob.verified_at = '2026-08-19T09:58:00.000Z'::timestamptz
  ) THEN
    RAISE EXCEPTION 'receipt-bound Mergin attachment was not completed exactly';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.mergin_attachment_import_events
    WHERE import_id = current_setting('rockdev_test.attachment_import_id')::uuid
      AND event_kind = 'REPLAYED'
  ) THEN
    RAISE EXCEPTION 'completed exact replay was not retained';
  END IF;
  BEGIN
    UPDATE rockdev.mergin_attachment_import_events SET detail = '{}'::jsonb
    WHERE import_id = current_setting('rockdev_test.attachment_import_id')::uuid
      AND event_kind = 'COMPLETED';
    RAISE EXCEPTION 'immutable attachment event was rewritten';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'immutable attachment event was rewritten'
       OR position('events are immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
  BEGIN
    UPDATE rockdev.mergin_attachment_imports
    SET source_binding = '{}'::jsonb
    WHERE id = current_setting('rockdev_test.attachment_import_id')::uuid;
    RAISE EXCEPTION 'terminal attachment source binding was rewritten';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'terminal attachment source binding was rewritten'
       OR position('terminal Mergin attachment import is immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

CREATE FUNCTION pg_temp.prepare_attachment_promotion_fixture(
  target_relative_path text,
  target_digest text,
  target_worker text
)
RETURNS jsonb
LANGUAGE plpgsql
AS $fixture$
DECLARE
  submission_id uuid := gen_random_uuid();
  source_feature_id uuid := gen_random_uuid();
  captured_at timestamptz := clock_timestamp();
  accepted_payload jsonb;
  accepted_event_id bigint;
  import_id uuid;
  claim jsonb;
  lease_token uuid;
  gateway_request jsonb;
  conflicting_evidence jsonb;
  conflicting_gateway_request jsonb;
  request rockdev.mergin_attachment_imports%ROWTYPE;
  source_receipt_body jsonb;
  source_receipt jsonb;
  promotion_intent jsonb;
BEGIN
  IF target_digest !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'fixture digest is invalid';
  END IF;
  INSERT INTO rockdev.photo_submissions (
    id, boulder_id, relative_path, uploader_user_id,
    source_feature_id, source_version, captured_at, source_kind,
    source_project_id
  ) VALUES (
    submission_id, 'a6400000-0000-4000-8000-000000000001',
    target_relative_path, 'a6000000-0000-4000-8000-000000000002',
    source_feature_id, 1, captured_at, 'MERGIN', 'attachment-test-project'
  );
  accepted_payload := jsonb_build_object(
    'sourceProjectId', 'attachment-test-project',
    'sourceProjectVersion', 1,
    'change', jsonb_build_object(
      'operation', 'UPSERT', 'entityKind', 'PHOTO_SUBMISSION',
      'featureId', source_feature_id,
      'payload', jsonb_build_object(
        'boulderFeatureId', 'a6410000-0000-4000-8000-000000000001'::uuid,
        'relativePath', target_relative_path,
        'capturedAt', captured_at
      )
    )
  );
  INSERT INTO rockdev.accepted_events (
    intake_batch_id, entity_type, entity_id, event_type, event_version,
    payload, payload_sha256, actor_user_id, occurred_at
  ) VALUES (
    'a6200000-0000-4000-8000-000000000001', 'photo_submission',
    submission_id, 'mergin.photo_submission.created', 1,
    accepted_payload, catalog.canonical_json_sha256(accepted_payload),
    'a6000000-0000-4000-8000-000000000002', captured_at
  ) RETURNING id INTO accepted_event_id;
  import_id := rockdev.enqueue_mergin_attachment_import(
    submission_id, 'a6200000-0000-4000-8000-000000000001', accepted_event_id
  );
  claim := rockdev.claim_mergin_attachment_import(target_worker, interval '5 minutes');
  IF claim ->> 'importId' IS DISTINCT FROM import_id::text THEN
    RAISE EXCEPTION 'fixture claimed an unexpected attachment import';
  END IF;
  lease_token := (claim ->> 'leaseToken')::uuid;
  gateway_request := jsonb_build_object(
    'schemaVersion', 1, 'authority', 'MERGIN_IMPORT',
    'requestId', import_id,
    'sourceBinding', jsonb_build_object(
      'schemaVersion', 1, 'kind', 'MERGIN_ATTACHMENT',
      'providerNamespace', 'attachment-test-provider',
      'upstreamProjectId', 'a6100000-0000-4000-8000-000000000001'::uuid,
      'projectPath', 'field/attachment-test-project', 'projectVersion', 1,
      'versionManifestSha256', repeat('3', 64),
      'relativePath', target_relative_path,
      'manifestFileChangeKind', 'UPDATED',
      'previousManifestFileSha1', repeat('5', 40),
      'manifestFileSha1', repeat('6', 40), 'manifestFileByteSize', 95
    ),
    'expectedSha256', target_digest, 'expectedByteSize', 95
  );
  PERFORM rockdev.stage_mergin_attachment_import(
    import_id, lease_token,
    jsonb_build_object(
      'schemaVersion', 1, 'versionCreatedAt', '2026-08-19T09:59:00.000Z',
      'manifestFileChangeKind', 'UPDATED',
      'previousManifestFileSha1', repeat('5', 40),
      'manifestFileSha1', repeat('6', 40), 'manifestFileByteSize', 95,
      'observedSha256', target_digest, 'observedByteSize', 95,
      'mimeType', 'image/png', 'width', 2, 'height', 2,
      'canonicalPixelSha256', repeat('8', 64),
      'pixelDecoderSha256', repeat('9', 64)
    ),
    gateway_request
  );
  SELECT * INTO STRICT request
  FROM rockdev.mergin_attachment_imports WHERE id = import_id;
  IF request.manifest_file_change_kind <> 'UPDATED'
     OR request.previous_manifest_file_sha1 <> repeat('5', 40)
     OR request.manifest_file_sha1 <> repeat('6', 40)
     OR request.previous_manifest_file_sha1 = request.manifest_file_sha1
     OR request.gateway_request IS DISTINCT FROM gateway_request THEN
    RAISE EXCEPTION 'UPDATED provenance was not persisted with a distinct prior SHA1';
  END IF;
  conflicting_evidence := jsonb_build_object(
    'schemaVersion', 1, 'versionCreatedAt', '2026-08-19T09:59:00.000Z',
    'manifestFileChangeKind', 'UPDATED',
    'previousManifestFileSha1', repeat('4', 40),
    'manifestFileSha1', repeat('6', 40), 'manifestFileByteSize', 95,
    'observedSha256', target_digest, 'observedByteSize', 95,
    'mimeType', 'image/png', 'width', 2, 'height', 2,
    'canonicalPixelSha256', repeat('8', 64),
    'pixelDecoderSha256', repeat('9', 64)
  );
  conflicting_gateway_request := jsonb_set(
    gateway_request,
    '{sourceBinding,previousManifestFileSha1}',
    to_jsonb(repeat('4', 40))
  );
  BEGIN
    PERFORM rockdev.stage_mergin_attachment_import(
      import_id, lease_token, conflicting_evidence,
      conflicting_gateway_request
    );
    RAISE EXCEPTION 'changed prior-SHA1 staged replay was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'changed prior-SHA1 staged replay was accepted'
       OR position('staged evidence replay conflicts' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
  source_receipt_body := jsonb_build_object(
    'schemaVersion', 1, 'authority', 'MERGIN_IMPORT',
    'requestId', import_id,
    'requestSha256', request.gateway_request_sha256,
    'sourceBindingSha256',
      catalog.canonical_json_sha256(gateway_request -> 'sourceBinding'),
    'object', jsonb_build_object(
      'schemaVersion', 1,
      'objectKey', 'sha256/' || substr(target_digest, 1, 2) || '/' || target_digest,
      'sha256', target_digest, 'byteSize', 95,
      'mimeType', 'image/png', 'width', 2, 'height', 2,
      'canonicalPixelSha256', repeat('8', 64),
      'pixelDecoderSha256', repeat('9', 64),
      'verifiedAt', '2026-08-19T10:00:01.000Z'
    )
  );
  source_receipt := source_receipt_body || jsonb_build_object(
    'receiptSha256', catalog.canonical_json_sha256(source_receipt_body)
  );
  PERFORM rockdev.bind_mergin_attachment_source_receipt(
    import_id, lease_token, source_receipt
  );
  promotion_intent := rockdev.begin_mergin_attachment_promotion(
    import_id, lease_token
  );
  IF promotion_intent IS NULL THEN
    RAISE EXCEPTION 'fixture did not durably begin promotion';
  END IF;
  RETURN jsonb_build_object(
    'importId', import_id,
    'photoSubmissionId', submission_id,
    'leaseToken', lease_token,
    'sourceReceipt', source_receipt,
    'promotionIntent', promotion_intent
  );
END;
$fixture$;

CREATE FUNCTION pg_temp.bind_attachment_protected_fixture(
  fixture jsonb,
  protected_verified_at text
)
RETURNS jsonb
LANGUAGE plpgsql
AS $fixture$
DECLARE
  request rockdev.mergin_attachment_imports%ROWTYPE;
  lease_token uuid := (fixture ->> 'leaseToken')::uuid;
  receipt_body jsonb;
  receipt jsonb;
BEGIN
  SELECT * INTO STRICT request
  FROM rockdev.mergin_attachment_imports
  WHERE id = (fixture ->> 'importId')::uuid;
  receipt_body := jsonb_build_object(
    'schemaVersion', 1,
    'authority', 'MERGIN_PROTECTED_PROMOTION',
    'outcome', 'PROMOTED',
    'requestId', request.id,
    'promotionIntentSha256', request.promotion_intent_sha256,
    'sourceRequestSha256', request.gateway_request_sha256,
    'sourceBindingSha256',
      catalog.canonical_json_sha256(request.gateway_request -> 'sourceBinding'),
    'sourceReceiptSha256', request.source_gateway_receipt_sha256,
    'object', jsonb_build_object(
      'schemaVersion', 1,
      'objectKey', 'sha256/' || substr(request.derived_sha256, 1, 2) || '/' ||
        request.derived_sha256,
      'sha256', request.derived_sha256,
      'byteSize', request.derived_byte_size,
      'mimeType', request.derived_mime_type,
      'width', request.derived_width,
      'height', request.derived_height,
      'canonicalPixelSha256', request.canonical_pixel_sha256,
      'pixelDecoderSha256', repeat('a', 64),
      'verifiedAt', protected_verified_at
    )
  );
  receipt := receipt_body || jsonb_build_object(
    'receiptSha256', catalog.canonical_json_sha256(receipt_body)
  );
  PERFORM rockdev.bind_mergin_attachment_protected_receipt(
    request.id, lease_token, receipt
  );
  RETURN receipt;
END;
$fixture$;

-- Tombstone outcomes are independently bound after intent. Canonical cleanup
-- identity, the exact reviewed target, and the source-current decision are all
-- checked by the database before the terminal state is chosen.
DO $test$
DECLARE
  source_stale boolean;
  fixture jsonb;
  import_id uuid;
  submission_id uuid;
  lease_token uuid;
  request rockdev.mergin_attachment_imports%ROWTYPE;
  blob_id uuid;
  cleanup_id uuid;
  mismatch_cleanup_id uuid;
  cleanup_binding text;
  mismatch_binding text;
  rejection_body jsonb;
  rejection_receipt jsonb;
  candidate_body jsonb;
  candidate_receipt jsonb;
BEGIN
  FOREACH source_stale IN ARRAY ARRAY[false, true] LOOP
    fixture := pg_temp.prepare_attachment_promotion_fixture(
      CASE WHEN source_stale
        THEN 'photos/rejection-stale.png'
        ELSE 'photos/rejection-current.png'
      END,
      CASE WHEN source_stale THEN repeat('c', 64) ELSE repeat('b', 64) END,
      CASE WHEN source_stale
        THEN 'attachment.rejection-stale'
        ELSE 'attachment.rejection-current'
      END
    );
    import_id := (fixture ->> 'importId')::uuid;
    submission_id := (fixture ->> 'photoSubmissionId')::uuid;
    lease_token := (fixture ->> 'leaseToken')::uuid;
    SELECT * INTO STRICT request
    FROM rockdev.mergin_attachment_imports WHERE id = import_id;
    blob_id := gen_random_uuid();
    cleanup_id := gen_random_uuid();
    INSERT INTO rockdev.media_blobs (
      id, object_key, sha256, byte_size, mime_type, width, height, verified_at
    ) VALUES (
      blob_id,
      'sha256/' || substr(request.derived_sha256, 1, 2) || '/' || request.derived_sha256,
      request.derived_sha256, request.derived_byte_size,
      request.derived_mime_type, request.derived_width, request.derived_height,
      '2026-08-19T10:00:01.000Z'
    );
    BEGIN
      mismatch_cleanup_id := gen_random_uuid();
      mismatch_binding := rockdev.compute_media_cleanup_target_binding_sha256(
        'PROTECTED_OBJECT', blob_id,
        'sha256/' || substr(request.derived_sha256, 1, 2) || '/' || request.derived_sha256,
        request.derived_sha256, request.derived_byte_size + 1,
        request.derived_mime_type, request.derived_width, request.derived_height,
        '2026-08-19T10:00:01.000Z', NULL, NULL, NULL, NULL
      );
      INSERT INTO rockdev.media_cleanup_requests (
        id, target_kind, blob_id, storage_key,
        expected_sha256, expected_byte_size, expected_mime_type,
        expected_width, expected_height, expected_verified_at,
        target_binding_sha256, state, requested_by, request_reason,
        minimum_retention, reviewed_by, reviewed_at, review_reason,
        review_retention, review_request_sha256, not_before, attempts
      ) VALUES (
        mismatch_cleanup_id, 'PROTECTED_OBJECT', blob_id,
        'sha256/' || substr(request.derived_sha256, 1, 2) || '/' || request.derived_sha256,
        request.derived_sha256, request.derived_byte_size + 1,
        request.derived_mime_type, request.derived_width, request.derived_height,
        '2026-08-19T10:00:01.000Z', mismatch_binding, 'APPROVED',
        'a6000000-0000-4000-8000-000000000002',
        'mismatched promotion rejection target', interval '30 days',
        'a6000000-0000-4000-8000-000000000001', clock_timestamp(),
        'independent reviewed cleanup', interval '30 days', repeat('e', 64),
        clock_timestamp() - interval '1 second', 1
      );
      candidate_body := jsonb_build_object(
        'schemaVersion', 1,
        'authority', 'MERGIN_PROTECTED_PROMOTION',
        'outcome', 'REJECTED',
        'rejectionCode', 'PROTECTED_DIGEST_TOMBSTONED',
        'requestId', request.id,
        'promotionIntentSha256', request.promotion_intent_sha256,
        'sourceRequestSha256', request.gateway_request_sha256,
        'sourceBindingSha256',
          catalog.canonical_json_sha256(request.gateway_request -> 'sourceBinding'),
        'sourceReceiptSha256', request.source_gateway_receipt_sha256,
        'sourceObjectSha256', request.derived_sha256,
        'cleanupRequestId', mismatch_cleanup_id,
        'targetBindingSha256', mismatch_binding
      );
      candidate_receipt := candidate_body || jsonb_build_object(
        'receiptSha256', catalog.canonical_json_sha256(candidate_body)
      );
      BEGIN
        PERFORM rockdev.bind_mergin_attachment_promotion_rejection(
          import_id, lease_token, candidate_receipt
        );
        RAISE EXCEPTION 'mismatched cleanup metadata authorized a rejection';
      EXCEPTION WHEN OTHERS THEN
        IF SQLERRM = 'mismatched cleanup metadata authorized a rejection'
           OR position('conflicts with retained cleanup' IN SQLERRM) = 0 THEN
          RAISE;
        END IF;
      END;
      IF EXISTS (
        SELECT 1 FROM rockdev.mergin_attachment_imports
        WHERE id = import_id AND promotion_rejection IS NOT NULL
      ) THEN
        RAISE EXCEPTION 'mismatched cleanup metadata mutated durable evidence';
      END IF;
      RAISE EXCEPTION 'rollback mismatched cleanup target probe';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM <> 'rollback mismatched cleanup target probe' THEN
        RAISE;
      END IF;
    END;
    cleanup_binding := rockdev.compute_media_cleanup_target_binding_sha256(
      'PROTECTED_OBJECT', blob_id,
      'sha256/' || substr(request.derived_sha256, 1, 2) || '/' || request.derived_sha256,
      request.derived_sha256, request.derived_byte_size,
      request.derived_mime_type, request.derived_width, request.derived_height,
      '2026-08-19T10:00:01.000Z', NULL, NULL, NULL, NULL
    );
    INSERT INTO rockdev.media_cleanup_requests (
      id, target_kind, blob_id, storage_key,
      expected_sha256, expected_byte_size, expected_mime_type,
      expected_width, expected_height, expected_verified_at,
      target_binding_sha256, requested_by, request_reason, minimum_retention
    ) VALUES (
      cleanup_id, 'PROTECTED_OBJECT', blob_id,
      'sha256/' || substr(request.derived_sha256, 1, 2) || '/' || request.derived_sha256,
      request.derived_sha256, request.derived_byte_size,
      request.derived_mime_type, request.derived_width, request.derived_height,
      '2026-08-19T10:00:01.000Z', cleanup_binding,
      'a6000000-0000-4000-8000-000000000002',
      'promotion rejection binding matrix', interval '30 days'
    );
    rejection_body := jsonb_build_object(
      'schemaVersion', 1,
      'authority', 'MERGIN_PROTECTED_PROMOTION',
      'outcome', 'REJECTED',
      'rejectionCode', 'PROTECTED_DIGEST_TOMBSTONED',
      'requestId', request.id,
      'promotionIntentSha256', request.promotion_intent_sha256,
      'sourceRequestSha256', request.gateway_request_sha256,
      'sourceBindingSha256',
        catalog.canonical_json_sha256(request.gateway_request -> 'sourceBinding'),
      'sourceReceiptSha256', request.source_gateway_receipt_sha256,
      'sourceObjectSha256', request.derived_sha256,
      'cleanupRequestId', cleanup_id,
      'targetBindingSha256', cleanup_binding
    );
    rejection_receipt := rejection_body || jsonb_build_object(
      'receiptSha256', catalog.canonical_json_sha256(rejection_body)
    );

    BEGIN
      PERFORM rockdev.bind_mergin_attachment_promotion_rejection(
        import_id, lease_token, rejection_receipt
      );
      RAISE EXCEPTION 'REQUESTED cleanup authorized a promotion rejection';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM = 'REQUESTED cleanup authorized a promotion rejection'
         OR position('conflicts with retained cleanup' IN SQLERRM) = 0 THEN
        RAISE;
      END IF;
    END;
    UPDATE rockdev.media_cleanup_requests
    SET state = 'APPROVED',
        reviewed_by = 'a6000000-0000-4000-8000-000000000001',
        reviewed_at = clock_timestamp(),
        review_reason = 'independent reviewed cleanup',
        review_retention = interval '30 days',
        review_request_sha256 = repeat('e', 64),
        not_before = clock_timestamp() - interval '1 second',
        attempts = 1
    WHERE id = cleanup_id;

    candidate_body := jsonb_set(
      rejection_body, '{targetBindingSha256}', to_jsonb(repeat('f', 64))
    );
    candidate_receipt := candidate_body || jsonb_build_object(
      'receiptSha256', catalog.canonical_json_sha256(candidate_body)
    );
    BEGIN
      PERFORM rockdev.bind_mergin_attachment_promotion_rejection(
        import_id, lease_token, candidate_receipt
      );
      RAISE EXCEPTION 'wrong cleanup binding authorized a promotion rejection';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM = 'wrong cleanup binding authorized a promotion rejection'
         OR position('conflicts with retained cleanup' IN SQLERRM) = 0 THEN
        RAISE;
      END IF;
    END;

    candidate_body := jsonb_set(
      rejection_body, '{cleanupRequestId}', to_jsonb(upper(cleanup_id::text))
    );
    candidate_receipt := candidate_body || jsonb_build_object(
      'receiptSha256', catalog.canonical_json_sha256(candidate_body)
    );
    BEGIN
      PERFORM rockdev.bind_mergin_attachment_promotion_rejection(
        import_id, lease_token, candidate_receipt
      );
      RAISE EXCEPTION 'uppercase cleanup UUID authorized a promotion rejection';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM = 'uppercase cleanup UUID authorized a promotion rejection'
         OR position('cleanup ID is invalid' IN SQLERRM) = 0 THEN
        RAISE;
      END IF;
    END;
    IF EXISTS (
      SELECT 1 FROM rockdev.mergin_attachment_imports
      WHERE id = import_id AND promotion_rejection IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'invalid promotion rejection mutated durable evidence';
    END IF;

    IF source_stale THEN
      UPDATE rockdev.photo_submissions
      SET boulder_id = 'a6400000-0000-4000-8000-000000000002'
      WHERE id = submission_id;
    END IF;
    PERFORM rockdev.bind_mergin_attachment_promotion_rejection(
      import_id, lease_token, rejection_receipt
    );
    PERFORM rockdev.bind_mergin_attachment_promotion_rejection(
      import_id, lease_token, rejection_receipt
    );
    PERFORM rockdev.resolve_mergin_attachment_import(import_id, lease_token);
    IF source_stale THEN
      IF NOT EXISTS (
        SELECT 1 FROM rockdev.mergin_attachment_imports
        WHERE id = import_id AND state = 'STALE' AND quarantine_code IS NULL
          AND terminal_evidence ->> 'cleanupRequestId' = cleanup_id::text
      ) THEN
        RAISE EXCEPTION 'stale promotion rejection was not resolved as STALE';
      END IF;
    ELSIF NOT EXISTS (
      SELECT 1 FROM rockdev.mergin_attachment_imports
      WHERE id = import_id AND state = 'QUARANTINED'
        AND quarantine_code = 'storage_binding_conflict'
        AND terminal_evidence ->> 'cleanupRequestId' = cleanup_id::text
    ) THEN
      RAISE EXCEPTION 'current promotion rejection was not quarantined';
    END IF;
  END LOOP;
END;
$test$;

-- A successful promotion after the source changes always records the actual
-- protected object. Only a newly inserted orphan gets a fresh 30-day review
-- request; an already tracked same-digest blob is retained without duplicating
-- cleanup authority. Metadata conflict remains QUARANTINED even when stale.
DO $test$
DECLARE
  fixture jsonb;
  import_id uuid;
  submission_id uuid;
  lease_token uuid;
  protected_receipt jsonb;
  request rockdev.mergin_attachment_imports%ROWTYPE;
  fixture_blob_id uuid;
BEGIN
  fixture := pg_temp.prepare_attachment_promotion_fixture(
    'photos/stale-novel-success.png', repeat('d', 64),
    'attachment.success-stale-novel'
  );
  import_id := (fixture ->> 'importId')::uuid;
  submission_id := (fixture ->> 'photoSubmissionId')::uuid;
  lease_token := (fixture ->> 'leaseToken')::uuid;
  protected_receipt := pg_temp.bind_attachment_protected_fixture(
    fixture, '2026-08-19T10:00:02.000Z'
  );
  UPDATE rockdev.photo_submissions
  SET boulder_id = 'a6400000-0000-4000-8000-000000000002'
  WHERE id = submission_id;
  PERFORM rockdev.resolve_mergin_attachment_import(import_id, lease_token);
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.mergin_attachment_imports AS attachment
    JOIN rockdev.media_blobs AS blob
      ON blob.id = (attachment.terminal_evidence ->> 'blobId')::uuid
    JOIN rockdev.media_cleanup_requests AS cleanup
      ON cleanup.id = (attachment.terminal_evidence ->> 'cleanupRequestId')::uuid
    WHERE attachment.id = import_id
      AND attachment.state = 'STALE'
      AND attachment.quarantine_code IS NULL
      AND blob.sha256 = repeat('d', 64)
      AND blob.verified_at = '2026-08-19T10:00:02.000Z'::timestamptz
      AND cleanup.blob_id = blob.id
      AND cleanup.state = 'REQUESTED'
      AND cleanup.minimum_retention = interval '30 days'
      AND cleanup.target_binding_sha256 =
        rockdev.compute_media_cleanup_target_binding_sha256(
          'PROTECTED_OBJECT', blob.id, blob.object_key, blob.sha256,
          blob.byte_size, blob.mime_type, blob.width, blob.height,
          blob.verified_at, NULL, NULL, NULL, NULL
        )
  ) THEN
    RAISE EXCEPTION 'stale novel protected success lacked exact cleanup review';
  END IF;

  fixture := pg_temp.prepare_attachment_promotion_fixture(
    'photos/stale-existing-success.png', repeat('e', 64),
    'attachment.success-stale-existing'
  );
  import_id := (fixture ->> 'importId')::uuid;
  submission_id := (fixture ->> 'photoSubmissionId')::uuid;
  lease_token := (fixture ->> 'leaseToken')::uuid;
  SELECT * INTO STRICT request
  FROM rockdev.mergin_attachment_imports WHERE id = import_id;
  fixture_blob_id := gen_random_uuid();
  INSERT INTO rockdev.media_blobs (
    id, object_key, sha256, byte_size, mime_type, width, height, verified_at
  ) VALUES (
    fixture_blob_id, 'sha256/ee/' || repeat('e', 64), repeat('e', 64), 95,
    'image/png', 2, 2, '2026-08-19T10:00:02.000Z'
  );
  protected_receipt := pg_temp.bind_attachment_protected_fixture(
    fixture, '2026-08-19T10:00:02.000Z'
  );
  UPDATE rockdev.photo_submissions
  SET boulder_id = 'a6400000-0000-4000-8000-000000000002'
  WHERE id = submission_id;
  PERFORM rockdev.resolve_mergin_attachment_import(import_id, lease_token);
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.mergin_attachment_imports
    WHERE id = import_id AND state = 'STALE'
      AND (terminal_evidence ->> 'blobId')::uuid = fixture_blob_id
      AND terminal_evidence ->> 'cleanupRequestId' IS NULL
  ) OR EXISTS (
    SELECT 1 FROM rockdev.media_cleanup_requests AS cleanup
    WHERE cleanup.blob_id = fixture_blob_id
  ) THEN
    RAISE EXCEPTION 'stale existing blob created duplicate cleanup authority';
  END IF;

  fixture := pg_temp.prepare_attachment_promotion_fixture(
    'photos/stale-metadata-conflict.png', repeat('f', 64),
    'attachment.success-stale-conflict'
  );
  import_id := (fixture ->> 'importId')::uuid;
  submission_id := (fixture ->> 'photoSubmissionId')::uuid;
  lease_token := (fixture ->> 'leaseToken')::uuid;
  fixture_blob_id := gen_random_uuid();
  INSERT INTO rockdev.media_blobs (
    id, object_key, sha256, byte_size, mime_type, width, height, verified_at
  ) VALUES (
    fixture_blob_id, 'sha256/ff/' || repeat('f', 64), repeat('f', 64), 95,
    'image/png', 2, 2, '2026-08-19T10:00:03.000Z'
  );
  protected_receipt := pg_temp.bind_attachment_protected_fixture(
    fixture, '2026-08-19T10:00:02.000Z'
  );
  UPDATE rockdev.photo_submissions
  SET boulder_id = 'a6400000-0000-4000-8000-000000000002'
  WHERE id = submission_id;
  PERFORM rockdev.resolve_mergin_attachment_import(import_id, lease_token);
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.mergin_attachment_imports
    WHERE id = import_id AND state = 'QUARANTINED'
      AND quarantine_code = 'storage_binding_conflict'
  ) OR EXISTS (
    SELECT 1 FROM rockdev.protected_photos WHERE id = import_id
  ) THEN
    RAISE EXCEPTION 'stale protected metadata mismatch was not quarantined';
  END IF;
END;
$test$;

-- A second source event becomes stale before claim; it is retained and never
-- published or silently adopted by the completed request above.
INSERT INTO rockdev.photo_submissions (
  id, boulder_id, relative_path, submitted_sha256, uploader_user_id,
  source_feature_id, source_version, captured_at, source_kind, source_project_id
) VALUES (
  'a6500000-0000-4000-8000-000000000002',
  'a6400000-0000-4000-8000-000000000001', 'photos/stale.png', repeat('a', 64),
  'a6000000-0000-4000-8000-000000000002',
  'a6510000-0000-4000-8000-000000000002', 1,
  '2026-08-19T10:01:00Z', 'MERGIN', 'attachment-test-project'
);
WITH source_payload AS (
  SELECT jsonb_build_object(
    'sourceProjectId', 'attachment-test-project', 'sourceProjectVersion', 1,
    'change', jsonb_build_object(
      'operation', 'UPSERT', 'entityKind', 'PHOTO_SUBMISSION',
      'featureId', 'a6510000-0000-4000-8000-000000000002'::uuid,
      'payload', jsonb_build_object(
        'boulderFeatureId', 'a6410000-0000-4000-8000-000000000001'::uuid,
        'relativePath', 'photos/stale.png', 'sha256', repeat('a', 64),
        'capturedAt', '2026-08-19T10:01:00Z'
      )
    )
  ) AS value
)
INSERT INTO rockdev.accepted_events (
  intake_batch_id, entity_type, entity_id, event_type, event_version,
  payload, payload_sha256, actor_user_id, occurred_at
)
SELECT 'a6200000-0000-4000-8000-000000000001', 'photo_submission',
       'a6500000-0000-4000-8000-000000000002',
       'mergin.photo_submission.created', 1, value,
       catalog.canonical_json_sha256(value),
       'a6000000-0000-4000-8000-000000000002', '2026-08-19T10:01:00Z'
FROM source_payload
RETURNING id AS stale_source_event_id \gset
SELECT rockdev.enqueue_mergin_attachment_import(
  'a6500000-0000-4000-8000-000000000002',
  'a6200000-0000-4000-8000-000000000001', :stale_source_event_id
) AS stale_import_id \gset
SELECT set_config('rockdev_test.stale_import_id', :'stale_import_id', true);
UPDATE rockdev.photo_submissions
SET boulder_id = 'a6400000-0000-4000-8000-000000000002'
WHERE id = 'a6500000-0000-4000-8000-000000000002';

DO $test$
DECLARE
  unexpected_claim jsonb;
BEGIN
  unexpected_claim := rockdev.claim_mergin_attachment_import(
    'attachment.test-2', interval '5 minutes'
  );
  IF unexpected_claim IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM rockdev.mergin_attachment_imports
    WHERE id = current_setting('rockdev_test.stale_import_id')::uuid
      AND state = 'STALE'
      AND terminal_evidence ->> 'reason' =
          'source_event_row_path_no_longer_current'
  ) THEN
    RAISE EXCEPTION 'stale source event/row/path binding was claimable';
  END IF;
END;
$test$;

DO $test$
BEGIN
  BEGIN
    INSERT INTO rockdev.photo_submissions (
      id, boulder_id, relative_path, uploader_user_id,
      source_feature_id, source_version, captured_at, source_kind, source_project_id
    ) VALUES (
      'a6500000-0000-4000-8000-000000000003',
      'a6400000-0000-4000-8000-000000000001', '../escape.png',
      'a6000000-0000-4000-8000-000000000002',
      'a6510000-0000-4000-8000-000000000003', 1,
      clock_timestamp(), 'MERGIN', 'attachment-test-project'
    );
    RAISE EXCEPTION 'non-canonical attachment path was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$test$;

ROLLBACK;
