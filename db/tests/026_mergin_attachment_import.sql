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
  source_feature_id, current_source_version, created_by, source_project_id
) VALUES (
  'a6300000-0000-4000-8000-000000000001', 'Attachment test site',
  ST_SetSRID(ST_MakePoint(-9.1, 38.7), 4326),
  'POTENTIAL_UNVISITED', 1,
  'a6310000-0000-4000-8000-000000000001', 1,
  'a6000000-0000-4000-8000-000000000002', 'attachment-test-project'
);
INSERT INTO rockdev.boulders (
  id, site_id, name, source_feature_id, current_source_version,
  created_by, source_project_id
) VALUES (
  'a6400000-0000-4000-8000-000000000001',
  'a6300000-0000-4000-8000-000000000001', 'Attachment test boulder',
  'a6410000-0000-4000-8000-000000000001', 1,
  'a6000000-0000-4000-8000-000000000002', 'attachment-test-project'
), (
  'a6400000-0000-4000-8000-000000000002',
  'a6300000-0000-4000-8000-000000000001', 'Attachment test alternate boulder',
  'a6410000-0000-4000-8000-000000000002', 1,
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

DO $test$
DECLARE
  request rockdev.mergin_attachment_imports%ROWTYPE;
BEGIN
  SELECT * INTO STRICT request FROM rockdev.mergin_attachment_imports
  WHERE id = :'attachment_import_id';
  IF request.state <> 'PENDING'
     OR request.id = request.photo_submission_id
     OR request.source_accepted_event_id <> :attachment_source_event_id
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

SELECT rockdev.stage_mergin_attachment_import(
  :'attachment_import_id', :'attachment_lease_token',
  jsonb_build_object(
    'schemaVersion', 1,
    'versionCreatedAt', '2026-08-19T09:59:00.000Z',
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
      'manifestFileSha1', repeat('6', 40), 'manifestFileByteSize', 95
    ),
    'expectedSha256', repeat('7', 64), 'expectedByteSize', 95
  )
);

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
SELECT rockdev.bind_mergin_attachment_receipt(
  :'attachment_import_id', :'attachment_lease_token', value
) FROM receipt;

DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.mergin_attachment_imports
    WHERE id = :'attachment_import_id' AND state = 'PUBLISHING'
      AND gateway_receipt IS NOT NULL AND completed_at IS NULL
  ) OR EXISTS (
    SELECT 1 FROM rockdev.protected_photos
    WHERE id = :'attachment_import_id'
  ) THEN
    RAISE EXCEPTION 'stable gateway receipt was not durably bound before completion';
  END IF;
END;
$test$;

SELECT rockdev.complete_mergin_attachment_import(
  :'attachment_import_id', :'attachment_lease_token'
);
SELECT rockdev.complete_mergin_attachment_import(
  :'attachment_import_id', :'attachment_lease_token'
);

DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.mergin_attachment_imports AS request
    JOIN rockdev.protected_photos AS photo ON photo.id = request.id
    JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
    WHERE request.id = :'attachment_import_id'
      AND request.state = 'COMPLETED'
      AND photo.submission_id = request.photo_submission_id
      AND photo.canonical_pixel_sha256 = repeat('8', 64)
      AND blob.sha256 = repeat('7', 64)
      AND blob.object_key = 'sha256/77/' || repeat('7', 64)
  ) THEN
    RAISE EXCEPTION 'receipt-bound Mergin attachment was not completed exactly';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.mergin_attachment_import_events
    WHERE import_id = :'attachment_import_id' AND event_kind = 'REPLAYED'
  ) THEN
    RAISE EXCEPTION 'completed exact replay was not retained';
  END IF;
  BEGIN
    UPDATE rockdev.mergin_attachment_import_events SET detail = '{}'::jsonb
    WHERE import_id = :'attachment_import_id' AND event_kind = 'COMPLETED';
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
    WHERE id = :'attachment_import_id';
    RAISE EXCEPTION 'terminal attachment source binding was rewritten';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'terminal attachment source binding was rewritten'
       OR position('terminal Mergin attachment import is immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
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
    WHERE id = :'stale_import_id' AND state = 'STALE'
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
