\set ON_ERROR_STOP on

BEGIN;

INSERT INTO iam.principals (id, kind) VALUES
  ('23000000-0000-4000-8000-000000000001', 'USER'),
  ('23000000-0000-4000-8000-000000000002', 'USER'),
  ('23000000-0000-4000-8000-000000000003', 'USER');
INSERT INTO iam.users (id, status, display_name) VALUES
  ('23000000-0000-4000-8000-000000000001', 'ACTIVE', 'Cleanup requester'),
  ('23000000-0000-4000-8000-000000000002', 'ACTIVE', 'Independent cleanup reviewer'),
  ('23000000-0000-4000-8000-000000000003', 'ACTIVE', 'Cleanup observer');
UPDATE iam.applications SET enabled = true WHERE key = 'rockdev';
INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
SELECT actor.id, role.id, 'media-retention-migration-test', actor.id
FROM (
  VALUES
    ('23000000-0000-4000-8000-000000000001'::uuid),
    ('23000000-0000-4000-8000-000000000002'::uuid)
) AS actor(id)
CROSS JOIN iam.roles AS role
WHERE role.application_key = 'rockdev' AND role.key = 'admin';

INSERT INTO rockdev.development_sites (
  id, name, location, current_state, current_state_version,
  current_potential, source_kind, created_by
) VALUES (
  '23000000-0000-4000-8000-000000000010',
  'Retention test site', ST_SetSRID(ST_Point(-9.1, 38.7), 4326),
  'SCOUTED', 1, 3, 'DIRECT',
  '23000000-0000-4000-8000-000000000001'
);
INSERT INTO rockdev.boulders (id, site_id, name, source_kind, created_by)
VALUES (
  '23000000-0000-4000-8000-000000000011',
  '23000000-0000-4000-8000-000000000010',
  'Retention test boulder', 'DIRECT',
  '23000000-0000-4000-8000-000000000001'
);

INSERT INTO rockdev.photo_upload_intents (
  id, boulder_id, uploader_user_id, mutation_id, request_sha256,
  original_file_name, staged_object_key, expected_sha256,
  expected_byte_size, expected_mime_type, expected_width, expected_height,
  captured_at, created_at, expires_at
) VALUES
  (
    '23000000-0000-4000-8000-000000000020',
    '23000000-0000-4000-8000-000000000011',
    '23000000-0000-4000-8000-000000000001',
    '23000000-0000-4000-8000-000000000021', repeat('1', 64),
    'expired.png', 'staged/rockdev/23000000-0000-4000-8000-000000000020',
    repeat('2', 64), 100, 'image/png', 10, 10,
    clock_timestamp() - interval '2 days',
    clock_timestamp() - interval '2 days',
    clock_timestamp() - interval '1 day'
  ),
  (
    '23000000-0000-4000-8000-000000000022',
    '23000000-0000-4000-8000-000000000011',
    '23000000-0000-4000-8000-000000000001',
    '23000000-0000-4000-8000-000000000023', repeat('3', 64),
    'rejected.png', 'staged/rockdev/23000000-0000-4000-8000-000000000022',
    repeat('4', 64), 100, 'image/png', 10, 10,
    clock_timestamp(), clock_timestamp(), clock_timestamp() + interval '15 minutes'
  ),
  (
    '23000000-0000-4000-8000-000000000024',
    '23000000-0000-4000-8000-000000000011',
    '23000000-0000-4000-8000-000000000001',
    '23000000-0000-4000-8000-000000000025', repeat('5', 64),
    'forged-rejection.png',
    'staged/rockdev/23000000-0000-4000-8000-000000000024',
    repeat('6', 64), 100, 'image/png', 10, 10,
    clock_timestamp(), clock_timestamp(), clock_timestamp() + interval '15 minutes'
  );

UPDATE rockdev.photo_upload_intents
SET state = 'EXPIRED'
WHERE id = '23000000-0000-4000-8000-000000000020';
WITH rejection AS (
  SELECT intent.id, jsonb_build_object(
      'schemaVersion', 1,
      'uploadId', intent.id,
      'stagedObjectKey', intent.staged_object_key,
      'expectedSha256', intent.expected_sha256,
      'expectedByteSize', intent.expected_byte_size,
      'expectedMimeType', intent.expected_mime_type,
      'expectedWidth', intent.expected_width,
      'expectedHeight', intent.expected_height,
      'observedSha256', intent.expected_sha256,
      'observedByteSize', intent.expected_byte_size,
      'pixelDecoderSha256', repeat('9', 64),
      'observedImageEvidence', NULL,
      'reason', 'image_decode_rejected',
      'rejectedAt', '2026-08-17T18:00:00.000Z'
    ) AS receipt
  FROM rockdev.photo_upload_intents AS intent
  WHERE intent.id = '23000000-0000-4000-8000-000000000022'
)
UPDATE rockdev.photo_upload_intents AS intent
SET state = 'CANCELLED',
    gateway_rejection_code = 'image_decode_rejected',
    gateway_rejection_receipt = rejection.receipt,
    gateway_rejection_receipt_sha256 =
      rockdev.upload_gateway_rejection_receipt_sha256(rejection.receipt)
FROM rejection
WHERE intent.id = rejection.id;

DO $test$
BEGIN
  IF (
    SELECT count(*)
    FROM rockdev.media_cleanup_requests
    WHERE upload_intent_id IN (
      '23000000-0000-4000-8000-000000000020',
      '23000000-0000-4000-8000-000000000022'
    )
      AND state = 'REQUESTED'
      AND minimum_retention = interval '7 days'
  ) <> 2 THEN
    RAISE EXCEPTION 'terminal uploads did not create retained cleanup requests';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.media_cleanup_requests
    WHERE upload_intent_id = '23000000-0000-4000-8000-000000000022'
      AND upload_terminal_state = 'CANCELLED'
      AND gateway_rejection_code = 'image_decode_rejected'
      AND gateway_rejection_receipt_sha256 =
        rockdev.upload_gateway_rejection_receipt_sha256(gateway_rejection_receipt)
      AND target_binding_sha256 ~ '^[a-f0-9]{64}$'
  ) THEN
    RAISE EXCEPTION 'gateway rejection request lacks exact terminal binding';
  END IF;
  IF rockdev.upload_gateway_rejection_receipt_sha256(
    (SELECT gateway_rejection_receipt
     FROM rockdev.photo_upload_intents
     WHERE id = '23000000-0000-4000-8000-000000000022')
  ) <> 'b32792631734712fc00ed93c552a82fceefd9509867c31c94a65fc26c08d1392' THEN
    RAISE EXCEPTION 'database rejection digest differs from the Node canonical JSON vector';
  END IF;
END;
$test$;

DO $test$
DECLARE
  intent rockdev.photo_upload_intents%ROWTYPE;
  receipt jsonb;
BEGIN
  SELECT * INTO STRICT intent
  FROM rockdev.photo_upload_intents
  WHERE id = '23000000-0000-4000-8000-000000000024';
  receipt := jsonb_build_object(
    'schemaVersion', 1,
    'uploadId', intent.id,
    'stagedObjectKey', intent.staged_object_key,
    'expectedSha256', intent.expected_sha256,
    'expectedByteSize', intent.expected_byte_size,
    'expectedMimeType', intent.expected_mime_type,
    'expectedWidth', intent.expected_width,
    'expectedHeight', intent.expected_height,
    'observedSha256', intent.expected_sha256,
    'observedByteSize', intent.expected_byte_size,
    'pixelDecoderSha256', repeat('7', 64),
    'observedImageEvidence', NULL,
    'reason', 'image_decode_rejected',
    'rejectedAt', '2026-08-17T18:01:00.000Z'
  );

  BEGIN
    UPDATE rockdev.photo_upload_intents
    SET state = 'CANCELLED',
        gateway_rejection_code = 'image_decode_rejected',
        gateway_rejection_receipt = receipt,
        gateway_rejection_receipt_sha256 = repeat('0', 64)
    WHERE id = intent.id;
    RAISE EXCEPTION 'expected forged rejection digest rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected forged rejection digest rejection'
       OR position('gateway_rejection_receipt_exact' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  receipt := receipt || jsonb_build_object('unreviewedField', true);
  BEGIN
    UPDATE rockdev.photo_upload_intents
    SET state = 'CANCELLED',
        gateway_rejection_code = 'image_decode_rejected',
        gateway_rejection_receipt = receipt,
        gateway_rejection_receipt_sha256 =
          rockdev.upload_gateway_rejection_receipt_sha256(receipt)
    WHERE id = intent.id;
    RAISE EXCEPTION 'expected extended rejection receipt rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected extended rejection receipt rejection'
       OR position('gateway_rejection_receipt_exact' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  IF EXISTS (
    SELECT 1
    FROM rockdev.media_cleanup_requests
    WHERE upload_intent_id = intent.id
  ) THEN
    RAISE EXCEPTION 'invalid rejection evidence created a cleanup request';
  END IF;
END;
$test$;

INSERT INTO rockdev.media_blobs (
  id, object_key, sha256, byte_size, mime_type, width, height, verified_at
) VALUES
  ('23000000-0000-4000-8000-000000000030', 'sha256/aa/' || repeat('a', 64), repeat('a', 64), 100, 'image/png', 10, 10, clock_timestamp()),
  ('23000000-0000-4000-8000-000000000031', 'sha256/bb/' || repeat('b', 64), repeat('b', 64), 100, 'image/png', 10, 10, clock_timestamp()),
  ('23000000-0000-4000-8000-000000000032', 'sha256/cc/' || repeat('c', 64), repeat('c', 64), 100, 'image/png', 10, 10, clock_timestamp()),
  ('23000000-0000-4000-8000-000000000033', 'sha256/dd/' || repeat('d', 64), repeat('d', 64), 100, 'image/png', 10, 10, clock_timestamp()),
  ('23000000-0000-4000-8000-000000000034', 'sha256/ee/' || repeat('e', 64), repeat('e', 64), 100, 'image/png', 10, 10, clock_timestamp()),
  ('23000000-0000-4000-8000-000000000035', 'sha256/10/' || repeat('10', 32), repeat('10', 32), 100, 'image/png', 10, 10, clock_timestamp()),
  ('23000000-0000-4000-8000-000000000036', 'sha256/20/' || repeat('20', 32), repeat('20', 32), 100, 'image/png', 10, 10, clock_timestamp()),
  ('23000000-0000-4000-8000-000000000037', 'sha256/30/' || repeat('30', 32), repeat('30', 32), 100, 'image/png', 10, 10, clock_timestamp()),
  ('23000000-0000-4000-8000-000000000038', 'sha256/40/' || repeat('40', 32), repeat('40', 32), 100, 'image/png', 10, 10, clock_timestamp()),
  ('23000000-0000-4000-8000-000000000039', 'sha256/50/' || repeat('50', 32), repeat('50', 32), 100, 'image/png', 10, 10, clock_timestamp()),
  ('23000000-0000-4000-8000-00000000003a', 'sha256/60/' || repeat('60', 32), repeat('60', 32), 100, 'image/png', 10, 10, clock_timestamp()),
  ('23000000-0000-4000-8000-00000000003b', 'sha256/70/' || repeat('70', 32), repeat('70', 32), 100, 'image/png', 10, 10, clock_timestamp()),
  ('23000000-0000-4000-8000-00000000003c', 'sha256/80/' || repeat('80', 32), repeat('80', 32), 100, 'image/png', 10, 10, clock_timestamp()),
  ('23000000-0000-4000-8000-00000000003d', 'sha256/90/' || repeat('90', 32), repeat('90', 32), 100, 'image/png', 10, 10, clock_timestamp());

-- Install an already committed Catalog source checkpoint without manufacturing
-- its unrelated import graph. Replica mode bypasses only the 022 fixture
-- validators; purgeability is evaluated normally after the row is present.
SET LOCAL session_replication_role = replica;
INSERT INTO catalog.rockdev_topo_media_checkpoints (
  id, import_receipt_id, proposal_id, topo_local_ref,
  source_snapshot_id, protected_photo_id, photo_source_blob_id,
  drawing_document_id, drawing_export_bundle_id, drawing_export_artifact_id,
  photo_asset_id, export_asset_id, photo_blob_sha256,
  background_pixel_sha256, export_bundle_sha256, export_manifest_sha256,
  export_artifact_sha256, line_mapping_sha256
) VALUES (
  '23000000-0000-4000-8000-000000000070',
  '23000000-0000-4000-8000-000000000071',
  '23000000-0000-4000-8000-000000000072',
  'retention-existing-source',
  '23000000-0000-4000-8000-000000000073',
  '23000000-0000-4000-8000-000000000074',
  '23000000-0000-4000-8000-00000000003c',
  '23000000-0000-4000-8000-000000000075',
  '23000000-0000-4000-8000-000000000076',
  '23000000-0000-4000-8000-000000000077',
  '23000000-0000-4000-8000-000000000078',
  '23000000-0000-4000-8000-000000000079',
  repeat('8', 64), repeat('1', 64), repeat('2', 64),
  repeat('3', 64), repeat('4', 64), repeat('5', 64)
);
SET LOCAL session_replication_role = origin;

DO $test$
BEGIN
  IF rockdev.media_blob_is_purgeable(
    '23000000-0000-4000-8000-00000000003c'
  ) THEN
    RAISE EXCEPTION 'Catalog checkpoint source was considered purgeable';
  END IF;
  BEGIN
    PERFORM rockdev.schedule_media_blob_purge(
      '23000000-0000-4000-8000-00000000003c',
      '23000000-0000-4000-8000-000000000001',
      'Must preserve a Catalog import source', interval '30 days'
    );
    RAISE EXCEPTION 'expected Catalog checkpoint source cleanup rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected Catalog checkpoint source cleanup rejection'
       OR position('still referenced' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

SELECT rockdev.schedule_media_blob_purge(
  '23000000-0000-4000-8000-000000000030',
  '23000000-0000-4000-8000-000000000001',
  'Exact object cleanup review', interval '30 days'
);

DO $test$
DECLARE
  replay_id uuid;
  first_request_id uuid;
BEGIN
  SELECT id INTO STRICT first_request_id
  FROM rockdev.media_cleanup_requests
  WHERE blob_id = '23000000-0000-4000-8000-000000000030'
    AND state <> 'CANCELLED';
  replay_id := rockdev.schedule_media_blob_purge(
    '23000000-0000-4000-8000-000000000030',
    '23000000-0000-4000-8000-000000000001',
    'Exact object cleanup review', interval '30 days'
  );
  IF replay_id <> first_request_id THEN
    RAISE EXCEPTION 'exact cleanup schedule replay created a second request';
  END IF;
  BEGIN
    PERFORM rockdev.schedule_media_blob_purge(
      '23000000-0000-4000-8000-000000000030',
      '23000000-0000-4000-8000-000000000001',
      'Different evidence', interval '30 days'
    );
    RAISE EXCEPTION 'expected conflicting cleanup replay rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected conflicting cleanup replay rejection'
       OR position('replay conflicts' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
  BEGIN
    PERFORM rockdev.review_media_cleanup_request(
      first_request_id,
      '23000000-0000-4000-8000-000000000001',
      true, 'Self approval is forbidden', interval '30 days'
    );
    RAISE EXCEPTION 'expected four-eyes cleanup rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected four-eyes cleanup rejection'
       OR position('independent reviewer' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

SELECT rockdev.review_media_cleanup_request(
  (SELECT id FROM rockdev.media_cleanup_requests
   WHERE blob_id = '23000000-0000-4000-8000-000000000030' AND state = 'REQUESTED'),
  '23000000-0000-4000-8000-000000000002',
  true, 'Independent review approved exact target', interval '30 days'
);

DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.media_cleanup_requests
    WHERE blob_id = '23000000-0000-4000-8000-000000000030'
      AND reviewed_by <> requested_by
      AND not_before >= reviewed_at + interval '30 days'
      AND rockdev.media_cleanup_has_exact_approval(id)
  ) THEN
    RAISE EXCEPTION 'reviewed cleanup lacks delayed exact approval evidence';
  END IF;
  BEGIN
    UPDATE rockdev.media_cleanup_requests
    SET not_before = clock_timestamp()
    WHERE blob_id = '23000000-0000-4000-8000-000000000030';
    RAISE EXCEPTION 'expected immutable review evidence rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected immutable review evidence rejection'
       OR position('review evidence cannot be changed' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

INSERT INTO rockdev.promotion_snapshots (
  id, site_id, site_aggregate_revision, canonical_payload,
  payload_sha256, created_by, visibility
) SELECT
  '23000000-0000-4000-8000-000000000040', id, aggregate_revision,
  '{"schemaVersion":1,"retentionTest":true}', repeat('f', 64),
  '23000000-0000-4000-8000-000000000001', 'MEMBERS'
FROM rockdev.development_sites
WHERE id = '23000000-0000-4000-8000-000000000010';

SELECT rockdev.schedule_media_blob_purge(
  '23000000-0000-4000-8000-000000000031',
  '23000000-0000-4000-8000-000000000001',
  'Will gain a reference before review', interval '30 days'
);
-- Simulate an independently committed reference that wins the race after the
-- request snapshot. The production trigger permits this while state is only
-- REQUESTED; replica mode bypasses the unrelated promotion-evidence fixture
-- validator, not the cleanup state machine under test.
SET LOCAL session_replication_role = replica;
INSERT INTO rockdev.promotion_snapshot_blobs (snapshot_id, blob_id)
VALUES (
  '23000000-0000-4000-8000-000000000040',
  '23000000-0000-4000-8000-000000000031'
);
SET LOCAL session_replication_role = origin;

DO $test$
BEGIN
  BEGIN
    PERFORM rockdev.review_media_cleanup_request(
      (SELECT id FROM rockdev.media_cleanup_requests
       WHERE blob_id = '23000000-0000-4000-8000-000000000031'
         AND state = 'REQUESTED'),
      '23000000-0000-4000-8000-000000000002',
      true, 'Must not approve a referenced target', interval '30 days'
    );
    RAISE EXCEPTION 'expected referenced review approval rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected referenced review approval rejection'
       OR position('gained a live reference' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
  IF rockdev.review_media_cleanup_request(
    (SELECT id FROM rockdev.media_cleanup_requests
     WHERE blob_id = '23000000-0000-4000-8000-000000000031'
       AND state = 'REQUESTED'),
    '23000000-0000-4000-8000-000000000002',
    false, 'Cancel because the target is referenced', interval '30 days'
  ) <> 'CANCELLED' THEN
    RAISE EXCEPTION 'safe cancellation of a stale requested target failed';
  END IF;
END;
$test$;

CREATE FUNCTION pg_temp.insert_due_approved_cleanup(
  request_id uuid,
  blob_id uuid
)
RETURNS void
LANGUAGE plpgsql
AS $helper$
DECLARE
  blob rockdev.media_blobs%ROWTYPE;
  binding text;
  review_sha text := encode(public.digest(request_id::text, 'sha256'), 'hex');
  evidence jsonb;
BEGIN
  SELECT * INTO STRICT blob FROM rockdev.media_blobs WHERE id = blob_id;
  binding := rockdev.compute_media_cleanup_target_binding_sha256(
    'PROTECTED_OBJECT', blob.id, blob.object_key, blob.sha256, blob.byte_size,
    blob.mime_type, blob.width, blob.height, blob.verified_at,
    NULL, NULL, NULL, NULL
  );
  INSERT INTO rockdev.media_cleanup_requests (
    id, target_kind, blob_id, storage_key, expected_sha256,
    expected_byte_size, expected_mime_type, expected_width, expected_height,
    expected_verified_at, target_binding_sha256, state, requested_by,
    request_reason, minimum_retention, requested_at,
    reviewed_by, reviewed_at, review_reason, review_retention,
    review_request_sha256, not_before
  ) VALUES (
    request_id, 'PROTECTED_OBJECT', blob.id, blob.object_key, blob.sha256,
    blob.byte_size, blob.mime_type, blob.width, blob.height, blob.verified_at,
    binding, 'APPROVED', '23000000-0000-4000-8000-000000000001',
    'Due reviewed cleanup test', interval '1 day', clock_timestamp() - interval '4 days',
    '23000000-0000-4000-8000-000000000002', clock_timestamp() - interval '3 days',
    'Independent due cleanup review', interval '1 day', review_sha,
    clock_timestamp() - interval '2 days'
  );
  evidence := jsonb_build_object(
    'schemaVersion', 1,
    'cleanupRequestId', request_id,
    'targetKind', 'PROTECTED_OBJECT',
    'targetBindingSha256', binding,
    'decision', 'APPROVED',
    'reviewRequestSha256', review_sha,
    'notBefore', clock_timestamp() - interval '2 days'
  );
  PERFORM rockdev.record_media_cleanup_evidence(
    request_id, 'APPROVED',
    '23000000-0000-4000-8000-000000000002', NULL, NULL, NULL, evidence
  );
END;
$helper$;

SELECT rockdev.schedule_media_blob_purge(
  '23000000-0000-4000-8000-00000000003d',
  '23000000-0000-4000-8000-000000000001',
  'Catalog source-reference lock review', interval '30 days'
);
SELECT rockdev.review_media_cleanup_request(
  (SELECT id FROM rockdev.media_cleanup_requests
   WHERE blob_id = '23000000-0000-4000-8000-00000000003d'
     AND state = 'REQUESTED'),
  '23000000-0000-4000-8000-000000000002',
  true, 'Lock the reviewed source before its retention window',
  interval '30 days'
);

DO $test$
BEGIN
  BEGIN
    INSERT INTO catalog.rockdev_topo_media_checkpoints (
      id, import_receipt_id, proposal_id, topo_local_ref,
      source_snapshot_id, protected_photo_id, photo_source_blob_id,
      drawing_document_id, drawing_export_bundle_id, drawing_export_artifact_id,
      photo_asset_id, export_asset_id, photo_blob_sha256,
      background_pixel_sha256, export_bundle_sha256, export_manifest_sha256,
      export_artifact_sha256, line_mapping_sha256
    ) VALUES (
      '23000000-0000-4000-8000-00000000007a',
      '23000000-0000-4000-8000-00000000007b',
      '23000000-0000-4000-8000-00000000007c',
      'retention-late-source',
      '23000000-0000-4000-8000-00000000007d',
      '23000000-0000-4000-8000-00000000007e',
      '23000000-0000-4000-8000-00000000003d',
      '23000000-0000-4000-8000-00000000007f',
      '23000000-0000-4000-8000-000000000080',
      '23000000-0000-4000-8000-000000000081',
      '23000000-0000-4000-8000-000000000082',
      '23000000-0000-4000-8000-000000000083',
      repeat('9', 64), repeat('1', 64), repeat('2', 64),
      repeat('3', 64), repeat('4', 64), repeat('5', 64)
    );
    RAISE EXCEPTION 'expected reviewed Catalog source reference lock rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected reviewed Catalog source reference lock rejection'
       OR position('locked for reviewed cleanup' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

SELECT pg_temp.insert_due_approved_cleanup(
  '23000000-0000-4000-8000-000000000050',
  '23000000-0000-4000-8000-000000000032'
);

DO $test$
DECLARE
  claim jsonb;
  receipt jsonb;
BEGIN
  claim := rockdev.claim_media_cleanup(
    '23000000-0000-4000-8000-000000000060', interval '5 minutes'
  );
  IF claim->>'cleanupRequestId' <> '23000000-0000-4000-8000-000000000050' THEN
    RAISE EXCEPTION 'worker claimed the wrong cleanup request';
  END IF;
  receipt := jsonb_build_object(
    'schemaVersion', 1,
    'cleanupRequestId', claim->>'cleanupRequestId',
    'leaseToken', claim->>'leaseToken',
    'workerInstanceId', claim->>'workerInstanceId',
    'targetBindingSha256', claim->>'targetBindingSha256',
    'targetKind', claim#>>'{target,kind}',
    'storageKey', claim#>>'{target,storageKey}',
    'sha256', claim#>>'{target,sha256}',
    'byteSize', (claim#>>'{target,byteSize}')::bigint,
    'outcome', 'DELETED',
    'preparedAt', clock_timestamp(),
    'completedAt', clock_timestamp()
  );
  IF NOT rockdev.complete_media_cleanup(
    (claim->>'cleanupRequestId')::uuid,
    (claim->>'leaseToken')::uuid,
    receipt
  ) THEN
    RAISE EXCEPTION 'cleanup completion did not return success';
  END IF;
  IF NOT rockdev.complete_media_cleanup(
    (claim->>'cleanupRequestId')::uuid,
    (claim->>'leaseToken')::uuid,
    receipt
  ) THEN
    RAISE EXCEPTION 'exact cleanup completion replay failed';
  END IF;
END;
$test$;

DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.media_blobs AS blob
    JOIN rockdev.media_cleanup_requests AS request ON request.blob_id = blob.id
    WHERE blob.id = '23000000-0000-4000-8000-000000000032'
      AND blob.purged_at IS NOT NULL
      AND request.state = 'COMPLETED'
      AND request.completed_at = blob.purged_at
      AND request.completion_receipt_sha256 ~ '^[a-f0-9]{64}$'
  ) THEN
    RAISE EXCEPTION 'physical cleanup receipt did not seal the database blob';
  END IF;
  BEGIN
    UPDATE rockdev.media_blobs
    SET purged_at = NULL
    WHERE id = '23000000-0000-4000-8000-000000000032';
    RAISE EXCEPTION 'expected purge evidence rollback rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected purge evidence rollback rejection'
       OR position('purge evidence cannot be changed' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

SELECT pg_temp.insert_due_approved_cleanup(
  '23000000-0000-4000-8000-000000000051',
  '23000000-0000-4000-8000-000000000033'
);

DO $test$
DECLARE
  claim jsonb;
  lease uuid;
  replay_lease uuid;
BEGIN
  FOR attempt_number IN 1..5 LOOP
    claim := rockdev.claim_media_cleanup(
      '23000000-0000-4000-8000-000000000061', interval '5 minutes'
    );
    IF claim->>'cleanupRequestId' <> '23000000-0000-4000-8000-000000000051' THEN
      RAISE EXCEPTION 'failure retry claimed the wrong request';
    END IF;
    lease := (claim->>'leaseToken')::uuid;
    replay_lease := lease;
    PERFORM rockdev.fail_media_cleanup(
      '23000000-0000-4000-8000-000000000051',
      lease, 'gateway_unavailable'
    );
    IF attempt_number < 5 THEN
      UPDATE rockdev.media_cleanup_requests
      SET next_attempt_at = clock_timestamp() - interval '1 second'
      WHERE id = '23000000-0000-4000-8000-000000000051';
    END IF;
  END LOOP;
  IF NOT rockdev.fail_media_cleanup(
    '23000000-0000-4000-8000-000000000051',
    replay_lease, 'gateway_unavailable'
  ) THEN
    RAISE EXCEPTION 'exact terminal failure replay failed';
  END IF;
END;
$test$;

DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.media_cleanup_requests
    WHERE id = '23000000-0000-4000-8000-000000000051'
      AND state = 'RECONCILIATION_REQUIRED'
      AND reconciliation_code = 'MAX_FAILURE_ATTEMPTS'
      AND failure_attempts = 5
      AND next_attempt_at IS NULL
  ) THEN
    RAISE EXCEPTION 'fixed retry budget did not block for reconciliation';
  END IF;
END;
$test$;

SELECT pg_temp.insert_due_approved_cleanup(
  '23000000-0000-4000-8000-000000000053',
  '23000000-0000-4000-8000-000000000035'
);

DO $test$
BEGIN
  IF NOT rockdev.cancel_media_cleanup_request(
    '23000000-0000-4000-8000-000000000053',
    '23000000-0000-4000-8000-000000000002',
    'Deliberate operator cancellation before any gateway preparation'
  ) THEN
    RAISE EXCEPTION 'operator cancellation did not return success';
  END IF;
  IF NOT rockdev.cancel_media_cleanup_request(
    '23000000-0000-4000-8000-000000000053',
    '23000000-0000-4000-8000-000000000002',
    'Deliberate operator cancellation before any gateway preparation'
  ) THEN
    RAISE EXCEPTION 'exact operator cancellation replay failed';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.media_cleanup_requests AS request
    JOIN rockdev.media_cleanup_events AS event ON event.request_id = request.id
    WHERE request.id = '23000000-0000-4000-8000-000000000053'
      AND request.state = 'CANCELLED'
      AND request.cancellation_code = 'OPERATOR_CANCELLED'
      AND request.attempts = 0
      AND event.event_kind = 'CANCELLED'
      AND event.actor_user_id = '23000000-0000-4000-8000-000000000002'
      AND event.detail->>'reason' =
        'Deliberate operator cancellation before any gateway preparation'
  ) THEN
    RAISE EXCEPTION 'preparation-free operator cancellation lacks exact evidence';
  END IF;
END;
$test$;

SELECT pg_temp.insert_due_approved_cleanup(
  '23000000-0000-4000-8000-000000000054',
  '23000000-0000-4000-8000-000000000036'
);

DO $test$
DECLARE
  claim jsonb;
BEGIN
  claim := rockdev.claim_media_cleanup(
    '23000000-0000-4000-8000-000000000063', interval '5 minutes'
  );
  IF claim->>'cleanupRequestId' <> '23000000-0000-4000-8000-000000000054' THEN
    RAISE EXCEPTION 'post-attempt cancellation fixture claimed the wrong request';
  END IF;
  PERFORM rockdev.fail_media_cleanup(
    (claim->>'cleanupRequestId')::uuid,
    (claim->>'leaseToken')::uuid,
    'gateway_unavailable'
  );
  BEGIN
    PERFORM rockdev.cancel_media_cleanup_request(
      '23000000-0000-4000-8000-000000000054',
      '23000000-0000-4000-8000-000000000002',
      'Unsafe cancellation after a gateway attempt'
    );
    RAISE EXCEPTION 'expected post-attempt cancellation rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected post-attempt cancellation rejection'
       OR position('may have reached the gateway' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

SELECT pg_temp.insert_due_approved_cleanup(
  '23000000-0000-4000-8000-000000000055',
  '23000000-0000-4000-8000-000000000037'
);

DO $test$
DECLARE
  first_claim jsonb;
  reclaimed_claim jsonb;
  first_claimed_at timestamptz;
  receipt jsonb;
BEGIN
  first_claim := rockdev.claim_media_cleanup(
    '23000000-0000-4000-8000-000000000064', interval '30 seconds'
  );
  IF first_claim->>'cleanupRequestId' <> '23000000-0000-4000-8000-000000000055' THEN
    RAISE EXCEPTION 'crash fixture claimed the wrong request';
  END IF;
  SELECT occurred_at INTO STRICT first_claimed_at
  FROM rockdev.media_cleanup_events
  WHERE request_id = '23000000-0000-4000-8000-000000000055'
    AND lease_token = (first_claim->>'leaseToken')::uuid
    AND event_kind = 'CLAIMED';
  UPDATE rockdev.media_cleanup_requests
  SET lease_expires_at = clock_timestamp() - interval '1 second'
  WHERE id = '23000000-0000-4000-8000-000000000055';
  reclaimed_claim := rockdev.claim_media_cleanup(
    '23000000-0000-4000-8000-000000000065', interval '5 minutes'
  );
  IF reclaimed_claim->>'cleanupRequestId' <>
       '23000000-0000-4000-8000-000000000055'
     OR reclaimed_claim->>'leaseToken' = first_claim->>'leaseToken'
     OR reclaimed_claim->>'workerInstanceId' = first_claim->>'workerInstanceId' THEN
    RAISE EXCEPTION 'expired crash lease was not rebound to an exact new worker lease';
  END IF;
  receipt := jsonb_build_object(
    'schemaVersion', 1,
    'cleanupRequestId', first_claim->>'cleanupRequestId',
    'leaseToken', first_claim->>'leaseToken',
    'workerInstanceId', first_claim->>'workerInstanceId',
    'targetBindingSha256', first_claim->>'targetBindingSha256',
    'targetKind', first_claim#>>'{target,kind}',
    'storageKey', first_claim#>>'{target,storageKey}',
    'sha256', first_claim#>>'{target,sha256}',
    'byteSize', (first_claim#>>'{target,byteSize}')::bigint,
    'outcome', 'DELETED',
    'preparedAt', first_claimed_at + interval '1 millisecond',
    'completedAt', first_claimed_at + interval '2 milliseconds'
  );
  PERFORM rockdev.complete_media_cleanup(
    (first_claim->>'cleanupRequestId')::uuid,
    (first_claim->>'leaseToken')::uuid,
    receipt
  );
  IF NOT rockdev.complete_media_cleanup(
    (first_claim->>'cleanupRequestId')::uuid,
    (first_claim->>'leaseToken')::uuid,
    receipt
  ) THEN
    RAISE EXCEPTION 'late crash receipt replay was not idempotent';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.media_cleanup_requests AS request
    JOIN rockdev.media_cleanup_events AS event ON event.request_id = request.id
    WHERE request.id = '23000000-0000-4000-8000-000000000055'
      AND request.state = 'COMPLETED'
      AND request.completion_disposition = 'LATE_RECONCILED'
      AND request.completion_lease_token = (first_claim->>'leaseToken')::uuid
      AND event.event_kind = 'LEASE_RECLAIMED'
      AND event.worker_instance_id =
        (reclaimed_claim->>'workerInstanceId')::uuid
  ) THEN
    RAISE EXCEPTION 'crash/reclaim completion did not retain both exact leases';
  END IF;
END;
$test$;

SELECT pg_temp.insert_due_approved_cleanup(
  '23000000-0000-4000-8000-000000000056',
  '23000000-0000-4000-8000-000000000038'
);

DO $test$
DECLARE
  claim jsonb;
BEGIN
  FOR attempt_number IN 1..5 LOOP
    claim := rockdev.claim_media_cleanup(
      '23000000-0000-4000-8000-000000000066', interval '30 seconds'
    );
    IF claim->>'cleanupRequestId' <> '23000000-0000-4000-8000-000000000056' THEN
      RAISE EXCEPTION 'claim budget fixture claimed the wrong request';
    END IF;
    UPDATE rockdev.media_cleanup_requests
    SET lease_expires_at = clock_timestamp() - interval '1 second'
    WHERE id = '23000000-0000-4000-8000-000000000056';
  END LOOP;
  IF rockdev.claim_media_cleanup(
    '23000000-0000-4000-8000-000000000066', interval '30 seconds'
  ) IS NOT NULL THEN
    RAISE EXCEPTION 'claim budget returned a sixth physical-deletion attempt';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.media_cleanup_requests AS request
    JOIN rockdev.media_cleanup_events AS event ON event.request_id = request.id
    WHERE request.id = '23000000-0000-4000-8000-000000000056'
      AND request.state = 'RECONCILIATION_REQUIRED'
      AND request.reconciliation_code = 'MAX_CLAIM_ATTEMPTS'
      AND request.attempts = 5
      AND event.event_kind = 'RECONCILIATION_REQUIRED'
      AND event.detail->>'reconciliationCode' = 'MAX_CLAIM_ATTEMPTS'
  ) THEN
    RAISE EXCEPTION 'fixed claim budget did not stop in retained reconciliation';
  END IF;
END;
$test$;

SELECT pg_temp.insert_due_approved_cleanup(
  '23000000-0000-4000-8000-000000000057',
  '23000000-0000-4000-8000-000000000039'
);

DO $test$
DECLARE
  claim jsonb;
  first_claim jsonb;
  first_claimed_at timestamptz;
  receipt jsonb;
BEGIN
  FOR attempt_number IN 1..5 LOOP
    IF attempt_number > 1 THEN
      UPDATE rockdev.media_cleanup_requests
      SET next_attempt_at = clock_timestamp() - interval '1 second'
      WHERE id = '23000000-0000-4000-8000-000000000057';
    END IF;
    claim := rockdev.claim_media_cleanup(
      '23000000-0000-4000-8000-000000000067', interval '5 minutes'
    );
    IF claim->>'cleanupRequestId' <> '23000000-0000-4000-8000-000000000057' THEN
      RAISE EXCEPTION 'failure exhaustion replay fixture claimed the wrong request';
    END IF;
    IF attempt_number = 1 THEN
      first_claim := claim;
      SELECT occurred_at INTO STRICT first_claimed_at
      FROM rockdev.media_cleanup_events
      WHERE request_id = '23000000-0000-4000-8000-000000000057'
        AND lease_token = (claim->>'leaseToken')::uuid
        AND event_kind = 'CLAIMED';
    END IF;
    PERFORM rockdev.fail_media_cleanup(
      (claim->>'cleanupRequestId')::uuid,
      (claim->>'leaseToken')::uuid,
      'gateway_unavailable'
    );
  END LOOP;
  receipt := jsonb_build_object(
    'schemaVersion', 1,
    'cleanupRequestId', first_claim->>'cleanupRequestId',
    'leaseToken', first_claim->>'leaseToken',
    'workerInstanceId', first_claim->>'workerInstanceId',
    'targetBindingSha256', first_claim->>'targetBindingSha256',
    'targetKind', first_claim#>>'{target,kind}',
    'storageKey', first_claim#>>'{target,storageKey}',
    'sha256', first_claim#>>'{target,sha256}',
    'byteSize', (first_claim#>>'{target,byteSize}')::bigint,
    'outcome', 'DELETED',
    'preparedAt', first_claimed_at + interval '1 millisecond',
    'completedAt', first_claimed_at + interval '2 milliseconds'
  );
  PERFORM rockdev.complete_media_cleanup(
    (first_claim->>'cleanupRequestId')::uuid,
    (first_claim->>'leaseToken')::uuid,
    receipt
  );
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.media_cleanup_requests
    WHERE id = '23000000-0000-4000-8000-000000000057'
      AND state = 'COMPLETED'
      AND reconciliation_code = 'MAX_FAILURE_ATTEMPTS'
      AND failure_attempts = 5
      AND completion_disposition = 'LATE_RECONCILED'
      AND completion_lease_token = (first_claim->>'leaseToken')::uuid
  ) THEN
    RAISE EXCEPTION 'retained receipt did not reconcile after failure exhaustion';
  END IF;
END;
$test$;

SELECT pg_temp.insert_due_approved_cleanup(
  '23000000-0000-4000-8000-000000000058',
  '23000000-0000-4000-8000-00000000003a'
);

DO $test$
DECLARE
  claim jsonb;
  claimed_at timestamptz;
  receipt jsonb;
BEGIN
  claim := rockdev.claim_media_cleanup(
    '23000000-0000-4000-8000-000000000068', interval '5 minutes'
  );
  IF claim->>'cleanupRequestId' <> '23000000-0000-4000-8000-000000000058' THEN
    RAISE EXCEPTION 'integrity incident fixture claimed the wrong request';
  END IF;
  SELECT occurred_at INTO STRICT claimed_at
  FROM rockdev.media_cleanup_events
  WHERE request_id = '23000000-0000-4000-8000-000000000058'
    AND lease_token = (claim->>'leaseToken')::uuid
    AND event_kind = 'CLAIMED';
  receipt := jsonb_build_object(
    'schemaVersion', 1,
    'cleanupRequestId', claim->>'cleanupRequestId',
    'leaseToken', claim->>'leaseToken',
    'workerInstanceId', claim->>'workerInstanceId',
    'targetBindingSha256', claim->>'targetBindingSha256',
    'targetKind', claim#>>'{target,kind}',
    'storageKey', claim#>>'{target,storageKey}',
    'sha256', claim#>>'{target,sha256}',
    'byteSize', (claim#>>'{target,byteSize}')::bigint,
    'outcome', 'DELETED',
    'preparedAt', claimed_at + interval '1 millisecond',
    'completedAt', claimed_at + interval '2 milliseconds'
  );
  SET LOCAL session_replication_role = replica;
  INSERT INTO rockdev.promotion_snapshot_blobs (snapshot_id, blob_id)
  VALUES (
    '23000000-0000-4000-8000-000000000040',
    '23000000-0000-4000-8000-00000000003a'
  );
  SET LOCAL session_replication_role = origin;
  PERFORM rockdev.complete_media_cleanup(
    (claim->>'cleanupRequestId')::uuid,
    (claim->>'leaseToken')::uuid,
    receipt
  );
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.media_cleanup_requests AS request
    JOIN rockdev.media_cleanup_events AS event ON event.request_id = request.id
    JOIN rockdev.media_blobs AS blob ON blob.id = request.blob_id
    WHERE request.id = '23000000-0000-4000-8000-000000000058'
      AND request.state = 'INTEGRITY_INCIDENT'
      AND request.completion_disposition = 'INTEGRITY_INCIDENT'
      AND blob.purged_at = request.completed_at
      AND event.event_kind = 'INTEGRITY_INCIDENT'
      AND event.detail->>'targetCurrent' = 'false'
  ) THEN
    RAISE EXCEPTION 'late reference after deletion did not seal an integrity incident';
  END IF;
END;
$test$;

SELECT pg_temp.insert_due_approved_cleanup(
  '23000000-0000-4000-8000-000000000059',
  '23000000-0000-4000-8000-00000000003b'
);

DO $test$
DECLARE
  claim jsonb;
  receipt jsonb;
BEGIN
  claim := rockdev.claim_media_cleanup(
    '23000000-0000-4000-8000-000000000069', interval '30 seconds'
  );
  IF claim->>'cleanupRequestId' <> '23000000-0000-4000-8000-000000000059' THEN
    RAISE EXCEPTION 'receipt chronology fixture claimed the wrong request';
  END IF;
  receipt := jsonb_build_object(
    'schemaVersion', 1,
    'cleanupRequestId', claim->>'cleanupRequestId',
    'leaseToken', claim->>'leaseToken',
    'workerInstanceId', '23000000-0000-4000-8000-00000000006a',
    'targetBindingSha256', claim->>'targetBindingSha256',
    'targetKind', claim#>>'{target,kind}',
    'storageKey', claim#>>'{target,storageKey}',
    'sha256', claim#>>'{target,sha256}',
    'byteSize', (claim#>>'{target,byteSize}')::bigint,
    'outcome', 'DELETED',
    'preparedAt', clock_timestamp(),
    'completedAt', clock_timestamp()
  );
  BEGIN
    PERFORM rockdev.complete_media_cleanup(
      (claim->>'cleanupRequestId')::uuid,
      (claim->>'leaseToken')::uuid,
      receipt
    );
    RAISE EXCEPTION 'expected wrong worker receipt rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected wrong worker receipt rejection'
       OR position('lacks an exact claim lease' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;

  receipt := jsonb_set(receipt, '{workerInstanceId}', to_jsonb(claim->>'workerInstanceId'));
  receipt := jsonb_set(
    receipt,
    '{preparedAt}',
    to_jsonb(((claim->>'leaseExpiresAt')::timestamptz + interval '1 second')::text)
  );
  receipt := jsonb_set(
    receipt,
    '{completedAt}',
    to_jsonb(((claim->>'leaseExpiresAt')::timestamptz + interval '2 seconds')::text)
  );
  BEGIN
    PERFORM rockdev.complete_media_cleanup(
      (claim->>'cleanupRequestId')::uuid,
      (claim->>'leaseToken')::uuid,
      receipt
    );
    RAISE EXCEPTION 'expected post-lease preparation rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected post-lease preparation rejection'
       OR position('outside its exact reviewed claim lease' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
  PERFORM rockdev.fail_media_cleanup(
    (claim->>'cleanupRequestId')::uuid,
    (claim->>'leaseToken')::uuid,
    'gateway_response_invalid'
  );
END;
$test$;

SELECT pg_temp.insert_due_approved_cleanup(
  '23000000-0000-4000-8000-000000000052',
  '23000000-0000-4000-8000-000000000034'
);

INSERT INTO rockdev.photo_submissions (
  id, boulder_id, submitted_sha256, uploader_user_id, captured_at,
  source_kind, upload_intent_id
) VALUES (
  '23000000-0000-4000-8000-000000000041',
  '23000000-0000-4000-8000-000000000011', repeat('e', 64),
  '23000000-0000-4000-8000-000000000001', clock_timestamp(),
  'DIRECT', '23000000-0000-4000-8000-000000000022'
);

DO $test$
BEGIN
  BEGIN
    INSERT INTO rockdev.protected_photos (
      id, submission_id, uploader_user_id, blob_id,
      canonical_pixel_sha256, pixel_decoder_sha256
    )
    VALUES (
      '23000000-0000-4000-8000-000000000042',
      '23000000-0000-4000-8000-000000000041',
      '23000000-0000-4000-8000-000000000001',
      '23000000-0000-4000-8000-000000000034',
      repeat('7', 64), repeat('8', 64)
    );
    RAISE EXCEPTION 'expected reviewed cleanup reference lock rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected reviewed cleanup reference lock rejection'
       OR position('locked for reviewed cleanup' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

SET LOCAL session_replication_role = replica;
INSERT INTO rockdev.promotion_snapshot_blobs (snapshot_id, blob_id)
VALUES (
  '23000000-0000-4000-8000-000000000040',
  '23000000-0000-4000-8000-000000000034'
);
SET LOCAL session_replication_role = origin;

DO $test$
BEGIN
  IF rockdev.claim_media_cleanup(
    '23000000-0000-4000-8000-000000000062', interval '5 minutes'
  ) IS NOT NULL THEN
    RAISE EXCEPTION 'stale target was returned as a worker claim';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.media_cleanup_requests AS request
    JOIN rockdev.media_cleanup_events AS event ON event.request_id = request.id
    WHERE request.id = '23000000-0000-4000-8000-000000000052'
      AND request.state = 'CANCELLED'
      AND request.cancellation_code = 'TARGET_STALE'
      AND event.event_kind = 'CANCELLED'
      AND event.detail->>'cancellationCode' = 'TARGET_STALE'
  ) THEN
    RAISE EXCEPTION 'stale claim did not create terminal audit evidence';
  END IF;
END;
$test$;

DO $test$
BEGIN
  BEGIN
    UPDATE rockdev.outbox
    SET payload = payload || '{"tampered":true}'::jsonb
    WHERE aggregate_id = (
      SELECT id FROM rockdev.media_cleanup_requests
      WHERE blob_id = '23000000-0000-4000-8000-000000000030'
    )
      AND topic = 'rockdev.media.cleanup.requested';
    RAISE EXCEPTION 'expected immutable cleanup outbox evidence rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected immutable cleanup outbox evidence rejection'
       OR position('outbox evidence fields are immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
  BEGIN
    DELETE FROM rockdev.media_cleanup_requests
    WHERE blob_id = '23000000-0000-4000-8000-000000000030';
    RAISE EXCEPTION 'expected retained cleanup request rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'expected retained cleanup request rejection'
       OR position('rows are immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

ROLLBACK;
