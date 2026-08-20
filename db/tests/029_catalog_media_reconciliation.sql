\set ON_ERROR_STOP on

BEGIN;

DO $test$
DECLARE
  fixture_run_id uuid := '29000000-0000-4000-8000-000000000001';
  fixture_object_sha256 text := repeat('a', 64);
  fixture_plan jsonb;
  fixture_move_evidence jsonb;
  recorded_run_id uuid;
  requested_audit_id bigint;
  moved_audit_id bigint;
  error_text text;
BEGIN
  fixture_plan := jsonb_build_object(
    'schemaVersion', 1,
    'status', 'READY',
    'runId', fixture_run_id::text,
    'capturedAt', '2026-08-20T02:00:00.000Z',
    'sourceCommit', repeat('b', 40),
    'planConfigSha256', repeat('9', 64),
    'runnerReleaseManifestSha256', repeat('0', 64),
    'databaseManifestSha256', repeat('c', 64),
    'fullDatabaseManifestSha256', repeat('e', 64),
    'storageManifestSha256', repeat('d', 64),
    'backupEpochId', '29000000-0000-4000-8000-000000000010',
    'databaseBackupManifestSha256', repeat('1', 64),
    'mediaBackupManifestSha256', repeat('2', 64),
    'platformBuildManifestSha256', repeat('3', 64),
    'operatorImageId', 'sha256:' || repeat('4', 64),
    'runnerAttestationSha256', repeat('8', 64),
    'quiescenceReceiptSha256', repeat('5', 64),
    'runtimeStateSha256', repeat('6', 64),
    'pixelDecoderSha256', repeat('7', 64),
    'quarantineCandidates', jsonb_build_array(jsonb_build_object(
      'sha256', fixture_object_sha256,
      'sourceObjectKey', 'catalog/sha256/aa/' || fixture_object_sha256,
      'quarantineObjectKey',
        'catalog-quarantine/' || fixture_run_id::text || '/sha256/aa/' ||
        fixture_object_sha256,
      'byteSize', 123,
      'provenanceStatus', 'UNBOUND_DISCOVERED'
    ))
  );
  fixture_move_evidence := jsonb_build_object(
    'schemaVersion', 1,
    'status', 'MOVED_VERIFIED',
    'runId', fixture_run_id::text,
    'planSha256', catalog.canonical_json_sha256(fixture_plan),
    'objectSha256', fixture_object_sha256,
    'sourceObjectKey', 'catalog/sha256/aa/' || fixture_object_sha256,
    'quarantineObjectKey',
      'catalog-quarantine/' || fixture_run_id::text || '/sha256/aa/' || fixture_object_sha256,
    'sourceAbsent', true,
    'mediaRootDevice', '2049',
    'destinationDevice', '2049',
    'destinationInode', '9001',
    'destinationMode', '0600',
    'destinationUid', 10002,
    'destinationGid', 10002,
    'destinationLinkCount', 1,
    'destinationByteSize', 123,
    'destinationSha256', fixture_object_sha256,
    'finalApplyQuiescenceReceiptSha256', repeat('1', 64),
    'applyRunnerAttestationSha256', repeat('2', 64),
    'applyRunnerReleaseManifestSha256', repeat('3', 64),
    'verifiedAt', '2026-08-20T02:10:00.000Z'
  );

  recorded_run_id := catalog.record_media_reconciliation_plan(fixture_plan);
  IF recorded_run_id <> fixture_run_id THEN
    RAISE EXCEPTION 'recorded reconciliation run ID changed';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM catalog.media_reconciliation_runs AS run
    JOIN audit.events AS event ON event.id = run.audit_event_id
    WHERE run.id = fixture_run_id
      AND run.plan = fixture_plan
      AND run.plan_sha256 = catalog.canonical_json_sha256(fixture_plan)
      AND run.runner_release_manifest_sha256 = repeat('0', 64)
      AND run.full_database_manifest_sha256 = repeat('e', 64)
      AND run.backup_epoch_id = '29000000-0000-4000-8000-000000000010'
      AND run.platform_build_manifest_sha256 = repeat('3', 64)
      AND run.operator_image_id = 'sha256:' || repeat('4', 64)
      AND run.quarantine_candidate_count = 1
      AND event.actor_service = 'catalog-media-reconciliation'
      AND event.action = 'catalog.media.reconciliation.plan_recorded'
      AND event.request_id = fixture_run_id
  ) THEN
    RAISE EXCEPTION 'recorded reconciliation plan or audit evidence is invalid';
  END IF;

  BEGIN
    PERFORM catalog.record_media_quarantine_event(
      fixture_run_id, fixture_object_sha256, 'MOVED', fixture_move_evidence
    );
    RAISE EXCEPTION 'expected moved-before-requested rejection';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS error_text = MESSAGE_TEXT;
    IF error_text NOT LIKE '%lacks its requested event%' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    PERFORM catalog.record_media_quarantine_event(
      fixture_run_id, repeat('e', 64), 'REQUESTED'
    );
    RAISE EXCEPTION 'expected unplanned-object rejection';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS error_text = MESSAGE_TEXT;
    IF error_text NOT LIKE '%absent from the recorded plan%' THEN
      RAISE;
    END IF;
  END;

  requested_audit_id := catalog.record_media_quarantine_event(
    fixture_run_id, fixture_object_sha256, 'REQUESTED'
  );
  PERFORM catalog.assert_media_quarantine_move_allowed(fixture_run_id, fixture_object_sha256);
  BEGIN
    PERFORM catalog.record_media_quarantine_event(
      fixture_run_id,
      fixture_object_sha256,
      'MOVED',
      fixture_move_evidence || jsonb_build_object('destinationByteSize', '123')
    );
    RAISE EXCEPTION 'expected stringly typed move evidence rejection';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS error_text = MESSAGE_TEXT;
    IF error_text NOT LIKE '%move evidence is invalid%' THEN
      RAISE;
    END IF;
  END;
  moved_audit_id := catalog.record_media_quarantine_event(
    fixture_run_id, fixture_object_sha256, 'MOVED', fixture_move_evidence
  );
  IF requested_audit_id = moved_audit_id
     OR (
       SELECT count(*)
       FROM catalog.media_quarantine_events
       WHERE media_quarantine_events.run_id = fixture_run_id
         AND media_quarantine_events.object_sha256 = fixture_object_sha256
     ) <> 2
     OR NOT EXISTS (
       SELECT 1
       FROM audit.events
       WHERE id = requested_audit_id
         AND action = 'catalog.media.quarantine.requested'
         AND detail->>'planSha256' = catalog.canonical_json_sha256(fixture_plan)
     )
     OR NOT EXISTS (
       SELECT 1
       FROM audit.events
       WHERE id = moved_audit_id
         AND action = 'catalog.media.quarantine.moved'
         AND detail->>'quarantineObjectKey' =
           'catalog-quarantine/' || fixture_run_id::text || '/sha256/aa/' ||
           fixture_object_sha256
         AND detail->>'moveEvidenceSha256' = catalog.canonical_json_sha256(fixture_move_evidence)
    )
     OR NOT EXISTS (
       SELECT 1
       FROM catalog.media_quarantine_events
       WHERE run_id = fixture_run_id
         AND object_sha256 = fixture_object_sha256
         AND event_kind = 'MOVED'
         AND move_evidence = fixture_move_evidence
         AND move_evidence_sha256 = catalog.canonical_json_sha256(fixture_move_evidence)
    ) THEN
    RAISE EXCEPTION 'quarantine requested/moved evidence is incomplete';
  END IF;

  BEGIN
    PERFORM catalog.record_media_quarantine_event(
      fixture_run_id, fixture_object_sha256, 'REQUESTED'
    );
    RAISE EXCEPTION 'expected duplicate event rejection';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  BEGIN
    UPDATE catalog.media_reconciliation_runs
    SET source_commit = repeat('f', 40)
    WHERE id = fixture_run_id;
    RAISE EXCEPTION 'expected immutable reconciliation run rejection';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS error_text = MESSAGE_TEXT;
    IF error_text NOT LIKE '%immutable%' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    DELETE FROM catalog.media_quarantine_events
    WHERE media_quarantine_events.run_id = fixture_run_id;
    RAISE EXCEPTION 'expected immutable quarantine event rejection';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS error_text = MESSAGE_TEXT;
    IF error_text NOT LIKE '%immutable%' THEN
      RAISE;
    END IF;
  END;
END;
$test$;

DO $test$
BEGIN
  IF EXISTS (
       SELECT 1 FROM pg_catalog.pg_proc AS routine
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = routine.pronamespace
       CROSS JOIN LATERAL aclexplode(coalesce(
         routine.proacl, acldefault('f', routine.proowner)
       )) AS privilege
       WHERE namespace.nspname = 'catalog'
         AND routine.proname IN (
           'record_media_reconciliation_plan',
           'record_media_quarantine_event',
           'assert_media_quarantine_move_allowed'
         )
         AND privilege.grantee = 0
         AND privilege.privilege_type = 'EXECUTE'
     ) OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_proc AS routine
       JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = routine.pronamespace
       WHERE namespace.nspname = 'catalog'
         AND routine.proname IN (
           'record_media_reconciliation_plan',
           'record_media_quarantine_event',
           'assert_media_quarantine_move_allowed'
         )
         AND NOT routine.prosecdef
     ) THEN
    RAISE EXCEPTION 'reconciliation function privilege boundary is not fail closed';
  END IF;
END;
$test$;

DO $test$
DECLARE
  invalid_plan jsonb := jsonb_build_object(
    'schemaVersion', 1,
    'status', 'READY',
    'runId', '29000000-0000-4000-8000-000000000002',
    'capturedAt', '2026-08-20T02:00:00.000Z',
    'sourceCommit', repeat('b', 40),
    'planConfigSha256', repeat('9', 64),
    'runnerReleaseManifestSha256', repeat('0', 64),
    'databaseManifestSha256', repeat('c', 64),
    'fullDatabaseManifestSha256', repeat('e', 64),
    'storageManifestSha256', repeat('d', 64),
    'backupEpochId', '29000000-0000-4000-8000-000000000011',
    'databaseBackupManifestSha256', repeat('1', 64),
    'mediaBackupManifestSha256', repeat('2', 64),
    'platformBuildManifestSha256', repeat('3', 64),
    'operatorImageId', 'sha256:' || repeat('4', 64),
    'runnerAttestationSha256', repeat('8', 64),
    'quiescenceReceiptSha256', repeat('5', 64),
    'runtimeStateSha256', repeat('6', 64),
    'pixelDecoderSha256', repeat('7', 64),
    'quarantineCandidates', jsonb_build_array(
      jsonb_build_object(
        'sha256', repeat('a', 64),
        'sourceObjectKey', 'catalog/sha256/aa/' || repeat('a', 64),
        'quarantineObjectKey',
          'catalog-quarantine/29000000-0000-4000-8000-000000000002/sha256/aa/' ||
          repeat('a', 64),
        'byteSize', 123,
        'provenanceStatus', 'UNBOUND_DISCOVERED'
      ),
      jsonb_build_object(
        'sha256', repeat('a', 64),
        'sourceObjectKey', 'catalog/sha256/aa/' || repeat('a', 64),
        'quarantineObjectKey',
          'catalog-quarantine/29000000-0000-4000-8000-000000000002/sha256/aa/' ||
          repeat('a', 64),
        'byteSize', 123,
        'provenanceStatus', 'UNBOUND_DISCOVERED'
      )
    )
  );
  error_text text;
BEGIN
  BEGIN
    PERFORM catalog.record_media_reconciliation_plan(invalid_plan);
    RAISE EXCEPTION 'expected duplicate quarantine candidate rejection';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS error_text = MESSAGE_TEXT;
    IF error_text NOT LIKE '%quarantine candidates are invalid%' THEN
      RAISE;
    END IF;
  END;
END;
$test$;

DO $test$
DECLARE
  fixture_run_id uuid := '29000000-0000-4000-8000-000000000003';
  fixture_user_id uuid := '29000000-0000-4000-8000-000000000004';
  object_sha256 text := repeat('f', 64);
  plan jsonb;
  error_text text;
BEGIN
  plan := jsonb_build_object(
    'schemaVersion', 1,
    'status', 'READY',
    'runId', fixture_run_id::text,
    'capturedAt', '2026-08-20T02:00:00.000Z',
    'sourceCommit', repeat('b', 40),
    'planConfigSha256', repeat('9', 64),
    'runnerReleaseManifestSha256', repeat('0', 64),
    'databaseManifestSha256', repeat('c', 64),
    'fullDatabaseManifestSha256', repeat('e', 64),
    'storageManifestSha256', repeat('d', 64),
    'backupEpochId', '29000000-0000-4000-8000-000000000012',
    'databaseBackupManifestSha256', repeat('1', 64),
    'mediaBackupManifestSha256', repeat('2', 64),
    'platformBuildManifestSha256', repeat('3', 64),
    'operatorImageId', 'sha256:' || repeat('4', 64),
    'runnerAttestationSha256', repeat('8', 64),
    'quiescenceReceiptSha256', repeat('5', 64),
    'runtimeStateSha256', repeat('6', 64),
    'pixelDecoderSha256', repeat('7', 64),
    'quarantineCandidates', jsonb_build_array(jsonb_build_object(
      'sha256', object_sha256,
      'sourceObjectKey', 'catalog/sha256/ff/' || object_sha256,
      'quarantineObjectKey',
        'catalog-quarantine/' || fixture_run_id::text || '/sha256/ff/' || object_sha256,
      'byteSize', 123,
      'provenanceStatus', 'UNBOUND_DISCOVERED'
    ))
  );
  PERFORM catalog.record_media_reconciliation_plan(plan);

  INSERT INTO iam.principals (id, kind) VALUES (fixture_user_id, 'USER');
  INSERT INTO iam.users (id, status, display_name)
  VALUES (fixture_user_id, 'ACTIVE', 'Catalog quarantine reference test');
  INSERT INTO catalog.media_assets (
    object_key, sha256, mime_type, byte_size, width, height,
    canonical_pixel_sha256, pixel_decoder_sha256, created_by
  ) VALUES (
    'catalog/sha256/ff/' || object_sha256,
    object_sha256,
    'image/png',
    123,
    1,
    1,
    repeat('a', 64),
    repeat('b', 64),
    fixture_user_id
  );

  BEGIN
    PERFORM catalog.record_media_quarantine_event(
      fixture_run_id, object_sha256, 'REQUESTED'
    );
    RAISE EXCEPTION 'expected referenced-object quarantine rejection';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS error_text = MESSAGE_TEXT;
    IF error_text NOT LIKE '%has a database reference%' THEN
      RAISE;
    END IF;
  END;
END;
$test$;

ROLLBACK;
