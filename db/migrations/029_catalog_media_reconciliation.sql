CREATE TYPE catalog.media_quarantine_event_kind AS ENUM (
  'REQUESTED',
  'MOVED'
);

CREATE TABLE catalog.media_reconciliation_runs (
  id uuid PRIMARY KEY,
  source_commit text NOT NULL CHECK (source_commit ~ '^[a-f0-9]{40}$'),
  plan_config_sha256 text NOT NULL CHECK (plan_config_sha256 ~ '^[a-f0-9]{64}$'),
  runner_release_manifest_sha256 text NOT NULL
    CHECK (runner_release_manifest_sha256 ~ '^[a-f0-9]{64}$'),
  captured_at timestamptz NOT NULL,
  database_manifest_sha256 text NOT NULL
    CHECK (database_manifest_sha256 ~ '^[a-f0-9]{64}$'),
  full_database_manifest_sha256 text NOT NULL
    CHECK (full_database_manifest_sha256 ~ '^[a-f0-9]{64}$'),
  storage_manifest_sha256 text NOT NULL
    CHECK (storage_manifest_sha256 ~ '^[a-f0-9]{64}$'),
  backup_epoch_id uuid NOT NULL,
  database_backup_manifest_sha256 text NOT NULL
    CHECK (database_backup_manifest_sha256 ~ '^[a-f0-9]{64}$'),
  media_backup_manifest_sha256 text NOT NULL
    CHECK (media_backup_manifest_sha256 ~ '^[a-f0-9]{64}$'),
  platform_build_manifest_sha256 text NOT NULL
    CHECK (platform_build_manifest_sha256 ~ '^[a-f0-9]{64}$'),
  operator_image_id text NOT NULL
    CHECK (operator_image_id ~ '^sha256:[a-f0-9]{64}$'),
  runner_attestation_sha256 text NOT NULL
    CHECK (runner_attestation_sha256 ~ '^[a-f0-9]{64}$'),
  quiescence_receipt_sha256 text NOT NULL
    CHECK (quiescence_receipt_sha256 ~ '^[a-f0-9]{64}$'),
  runtime_state_sha256 text NOT NULL
    CHECK (runtime_state_sha256 ~ '^[a-f0-9]{64}$'),
  pixel_decoder_sha256 text NOT NULL
    CHECK (pixel_decoder_sha256 ~ '^[a-f0-9]{64}$'),
  plan jsonb NOT NULL CHECK (jsonb_typeof(plan) = 'object'),
  plan_sha256 text NOT NULL UNIQUE CHECK (plan_sha256 ~ '^[a-f0-9]{64}$'),
  quarantine_candidate_count integer NOT NULL
    CHECK (quarantine_candidate_count BETWEEN 0 AND 100000),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  audit_event_id bigint NOT NULL UNIQUE REFERENCES audit.events(id) ON DELETE RESTRICT,
  CHECK (plan_sha256 = catalog.canonical_json_sha256(plan))
);

CREATE TRIGGER catalog_media_reconciliation_run_immutable
BEFORE UPDATE OR DELETE ON catalog.media_reconciliation_runs
FOR EACH ROW EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE TRIGGER catalog_media_reconciliation_run_reject_truncate
BEFORE TRUNCATE ON catalog.media_reconciliation_runs
FOR EACH STATEMENT EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE TABLE catalog.media_quarantine_events (
  run_id uuid NOT NULL
    REFERENCES catalog.media_reconciliation_runs(id) ON DELETE RESTRICT,
  object_sha256 text NOT NULL CHECK (object_sha256 ~ '^[a-f0-9]{64}$'),
  event_kind catalog.media_quarantine_event_kind NOT NULL,
  source_object_key text NOT NULL CHECK (
    source_object_key =
      'catalog/sha256/' || left(object_sha256, 2) || '/' || object_sha256
  ),
  quarantine_object_key text NOT NULL,
  byte_size bigint NOT NULL CHECK (byte_size > 0),
  provenance_status text NOT NULL CHECK (
    provenance_status IN ('COMPLETE_UNCHECKPOINTED_COPY_LEDGER', 'UNBOUND_DISCOVERED')
  ),
  move_evidence jsonb,
  move_evidence_sha256 text CHECK (move_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  audit_event_id bigint NOT NULL UNIQUE REFERENCES audit.events(id) ON DELETE RESTRICT,
  PRIMARY KEY (run_id, object_sha256, event_kind),
  CHECK (
    quarantine_object_key =
      'catalog-quarantine/' || run_id::text || '/sha256/' ||
      left(object_sha256, 2) || '/' || object_sha256
  ),
  CHECK (
    (event_kind = 'REQUESTED' AND move_evidence IS NULL AND move_evidence_sha256 IS NULL)
    OR
    (event_kind = 'MOVED' AND jsonb_typeof(move_evidence) = 'object'
      AND move_evidence_sha256 = catalog.canonical_json_sha256(move_evidence))
  )
);

CREATE TRIGGER catalog_media_quarantine_event_immutable
BEFORE UPDATE OR DELETE ON catalog.media_quarantine_events
FOR EACH ROW EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE TRIGGER catalog_media_quarantine_event_reject_truncate
BEFORE TRUNCATE ON catalog.media_quarantine_events
FOR EACH STATEMENT EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE OR REPLACE FUNCTION catalog.record_media_reconciliation_plan(target_plan jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, catalog, audit
AS $$
DECLARE
  target_run_id uuid;
  target_captured_at timestamptz;
  target_backup_epoch_id uuid;
  candidate_count integer;
  target_plan_sha256 text;
  target_audit_event_id bigint;
BEGIN
  IF target_plan IS NULL
     OR jsonb_typeof(target_plan) <> 'object'
     OR (SELECT count(*) FROM jsonb_object_keys(target_plan)) <> 20
     OR jsonb_typeof(target_plan->'schemaVersion') <> 'number'
     OR target_plan->>'schemaVersion' <> '1'
     OR target_plan->>'status' <> 'READY'
     OR jsonb_typeof(target_plan->'runId') <> 'string'
     OR jsonb_typeof(target_plan->'capturedAt') <> 'string'
     OR jsonb_typeof(target_plan->'sourceCommit') <> 'string'
     OR jsonb_typeof(target_plan->'planConfigSha256') <> 'string'
     OR jsonb_typeof(target_plan->'runnerReleaseManifestSha256') <> 'string'
     OR jsonb_typeof(target_plan->'databaseManifestSha256') <> 'string'
     OR jsonb_typeof(target_plan->'fullDatabaseManifestSha256') <> 'string'
     OR jsonb_typeof(target_plan->'storageManifestSha256') <> 'string'
     OR jsonb_typeof(target_plan->'backupEpochId') <> 'string'
     OR jsonb_typeof(target_plan->'databaseBackupManifestSha256') <> 'string'
     OR jsonb_typeof(target_plan->'mediaBackupManifestSha256') <> 'string'
     OR jsonb_typeof(target_plan->'platformBuildManifestSha256') <> 'string'
     OR jsonb_typeof(target_plan->'operatorImageId') <> 'string'
     OR jsonb_typeof(target_plan->'runnerAttestationSha256') <> 'string'
     OR jsonb_typeof(target_plan->'quiescenceReceiptSha256') <> 'string'
     OR jsonb_typeof(target_plan->'runtimeStateSha256') <> 'string'
     OR jsonb_typeof(target_plan->'pixelDecoderSha256') <> 'string'
     OR jsonb_typeof(target_plan->'quarantineCandidates') <> 'array'
     OR target_plan - ARRAY[
       'schemaVersion', 'status', 'runId', 'capturedAt', 'sourceCommit',
       'planConfigSha256', 'runnerReleaseManifestSha256',
       'databaseManifestSha256', 'fullDatabaseManifestSha256',
       'storageManifestSha256', 'backupEpochId',
       'databaseBackupManifestSha256', 'mediaBackupManifestSha256',
       'platformBuildManifestSha256', 'operatorImageId',
       'runnerAttestationSha256',
       'quiescenceReceiptSha256', 'runtimeStateSha256', 'pixelDecoderSha256',
       'quarantineCandidates'
     ] <> '{}'::jsonb THEN
    RAISE EXCEPTION 'Catalog media reconciliation plan shape is invalid';
  END IF;

  BEGIN
    target_run_id := (target_plan->>'runId')::uuid;
    target_captured_at := (target_plan->>'capturedAt')::timestamptz;
    target_backup_epoch_id := (target_plan->>'backupEpochId')::uuid;
  EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
    RAISE EXCEPTION 'Catalog media reconciliation plan identity or timestamp is invalid';
  END;
  IF target_plan->>'runId' <> target_run_id::text
     OR target_plan->>'capturedAt' !~
       '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
     OR target_plan->>'sourceCommit' !~ '^[a-f0-9]{40}$'
     OR target_plan->>'planConfigSha256' !~ '^[a-f0-9]{64}$'
     OR target_plan->>'runnerReleaseManifestSha256' !~ '^[a-f0-9]{64}$'
     OR target_plan->>'databaseManifestSha256' !~ '^[a-f0-9]{64}$'
     OR target_plan->>'fullDatabaseManifestSha256' !~ '^[a-f0-9]{64}$'
     OR target_plan->>'storageManifestSha256' !~ '^[a-f0-9]{64}$'
     OR target_plan->>'backupEpochId' <> target_backup_epoch_id::text
     OR target_plan->>'databaseBackupManifestSha256' !~ '^[a-f0-9]{64}$'
     OR target_plan->>'mediaBackupManifestSha256' !~ '^[a-f0-9]{64}$'
     OR target_plan->>'platformBuildManifestSha256' !~ '^[a-f0-9]{64}$'
     OR target_plan->>'operatorImageId' !~ '^sha256:[a-f0-9]{64}$'
     OR target_plan->>'runnerAttestationSha256' !~ '^[a-f0-9]{64}$'
     OR target_plan->>'quiescenceReceiptSha256' !~ '^[a-f0-9]{64}$'
     OR target_plan->>'runtimeStateSha256' !~ '^[a-f0-9]{64}$'
     OR target_plan->>'pixelDecoderSha256' !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Catalog media reconciliation plan evidence is invalid';
  END IF;

  candidate_count := jsonb_array_length(target_plan->'quarantineCandidates');
  IF candidate_count > 100000
     OR EXISTS (
       SELECT 1
       FROM jsonb_array_elements(target_plan->'quarantineCandidates') AS candidate(value)
       WHERE jsonb_typeof(candidate.value) <> 'object'
          OR (SELECT count(*) FROM jsonb_object_keys(candidate.value)) <> 5
          OR candidate.value - ARRAY[
            'sha256', 'sourceObjectKey', 'quarantineObjectKey', 'byteSize',
            'provenanceStatus'
          ] <> '{}'::jsonb
          OR jsonb_typeof(candidate.value->'sha256') <> 'string'
          OR jsonb_typeof(candidate.value->'sourceObjectKey') <> 'string'
          OR jsonb_typeof(candidate.value->'quarantineObjectKey') <> 'string'
          OR jsonb_typeof(candidate.value->'byteSize') <> 'number'
          OR jsonb_typeof(candidate.value->'provenanceStatus') <> 'string'
          OR candidate.value->>'sha256' !~ '^[a-f0-9]{64}$'
          OR candidate.value->>'sourceObjectKey' <>
            'catalog/sha256/' || left((candidate.value->>'sha256'), 2) || '/' ||
            (candidate.value->>'sha256')
          OR candidate.value->>'quarantineObjectKey' <>
            'catalog-quarantine/' || target_run_id::text || '/sha256/' ||
            left((candidate.value->>'sha256'), 2) || '/' ||
            (candidate.value->>'sha256')
          OR candidate.value->>'byteSize' !~ '^[1-9][0-9]*$'
          OR length(candidate.value->>'byteSize') > 18
          OR candidate.value->>'provenanceStatus' NOT IN (
            'COMPLETE_UNCHECKPOINTED_COPY_LEDGER', 'UNBOUND_DISCOVERED'
          )
     )
     OR (
       SELECT count(*)
       FROM (
         SELECT DISTINCT candidate.value->>'sha256'
         FROM jsonb_array_elements(target_plan->'quarantineCandidates') AS candidate(value)
       ) AS distinct_candidate
     ) <> candidate_count THEN
    RAISE EXCEPTION 'Catalog media reconciliation quarantine candidates are invalid';
  END IF;

  target_plan_sha256 := catalog.canonical_json_sha256(target_plan);
  INSERT INTO audit.events (
    actor_service, action, target_type, target_id, request_id, detail
  ) VALUES (
    'catalog-media-reconciliation',
    'catalog.media.reconciliation.plan_recorded',
    'catalog.media_reconciliation_run',
    target_run_id::text,
    target_run_id,
    jsonb_build_object(
      'planSha256', target_plan_sha256,
      'planConfigSha256', target_plan->>'planConfigSha256',
      'runnerReleaseManifestSha256', target_plan->>'runnerReleaseManifestSha256',
      'databaseManifestSha256', target_plan->>'databaseManifestSha256',
      'fullDatabaseManifestSha256', target_plan->>'fullDatabaseManifestSha256',
      'storageManifestSha256', target_plan->>'storageManifestSha256',
      'backupEpochId', target_plan->>'backupEpochId',
      'databaseBackupManifestSha256', target_plan->>'databaseBackupManifestSha256',
      'mediaBackupManifestSha256', target_plan->>'mediaBackupManifestSha256',
      'platformBuildManifestSha256', target_plan->>'platformBuildManifestSha256',
      'operatorImageId', target_plan->>'operatorImageId',
      'runnerAttestationSha256', target_plan->>'runnerAttestationSha256',
      'quiescenceReceiptSha256', target_plan->>'quiescenceReceiptSha256',
      'runtimeStateSha256', target_plan->>'runtimeStateSha256',
      'pixelDecoderSha256', target_plan->>'pixelDecoderSha256',
      'quarantineCandidateCount', candidate_count
    )
  ) RETURNING id INTO target_audit_event_id;

  INSERT INTO catalog.media_reconciliation_runs (
    id, source_commit, plan_config_sha256, runner_release_manifest_sha256,
    captured_at, database_manifest_sha256,
    full_database_manifest_sha256, storage_manifest_sha256, backup_epoch_id,
    database_backup_manifest_sha256, media_backup_manifest_sha256,
    platform_build_manifest_sha256, operator_image_id,
    runner_attestation_sha256,
    quiescence_receipt_sha256, runtime_state_sha256, pixel_decoder_sha256,
    plan, plan_sha256,
    quarantine_candidate_count, audit_event_id
  ) VALUES (
    target_run_id,
    target_plan->>'sourceCommit',
    target_plan->>'planConfigSha256',
    target_plan->>'runnerReleaseManifestSha256',
    target_captured_at,
    target_plan->>'databaseManifestSha256',
    target_plan->>'fullDatabaseManifestSha256',
    target_plan->>'storageManifestSha256',
    target_backup_epoch_id,
    target_plan->>'databaseBackupManifestSha256',
    target_plan->>'mediaBackupManifestSha256',
    target_plan->>'platformBuildManifestSha256',
    target_plan->>'operatorImageId',
    target_plan->>'runnerAttestationSha256',
    target_plan->>'quiescenceReceiptSha256',
    target_plan->>'runtimeStateSha256',
    target_plan->>'pixelDecoderSha256',
    target_plan,
    target_plan_sha256,
    candidate_count,
    target_audit_event_id
  );
  RETURN target_run_id;
END;
$$;

CREATE OR REPLACE FUNCTION catalog.record_media_quarantine_event(
  target_run_id uuid,
  target_object_sha256 text,
  target_event_kind catalog.media_quarantine_event_kind,
  target_move_evidence jsonb DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, catalog, audit
AS $$
DECLARE
  run_record catalog.media_reconciliation_runs%ROWTYPE;
  candidate jsonb;
  target_audit_event_id bigint;
  target_move_evidence_sha256 text;
BEGIN
  SELECT *
  INTO run_record
  FROM catalog.media_reconciliation_runs
  WHERE id = target_run_id
  FOR SHARE;
  IF run_record.id IS NULL THEN
    RAISE EXCEPTION 'Catalog media reconciliation run does not exist';
  END IF;
  IF target_event_kind IS NULL THEN
    RAISE EXCEPTION 'Catalog media quarantine event kind is required';
  END IF;
  IF target_object_sha256 IS NULL OR target_object_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Catalog media quarantine digest is invalid';
  END IF;

  SELECT candidate_row.value
  INTO candidate
  FROM jsonb_array_elements(run_record.plan->'quarantineCandidates') AS candidate_row(value)
  WHERE candidate_row.value->>'sha256' = target_object_sha256;
  IF candidate IS NULL THEN
    RAISE EXCEPTION 'Catalog media quarantine object is absent from the recorded plan';
  END IF;
  LOCK TABLE catalog.media_assets IN SHARE MODE;
  IF EXISTS (
    SELECT 1
    FROM catalog.media_assets AS asset
    WHERE asset.sha256 = target_object_sha256
       OR asset.object_key = candidate->>'sourceObjectKey'
  ) THEN
    RAISE EXCEPTION 'Catalog media quarantine object has a database reference';
  END IF;
  IF target_event_kind = 'MOVED'
     AND NOT EXISTS (
       SELECT 1
       FROM catalog.media_quarantine_events AS event
       WHERE event.run_id = target_run_id
         AND event.object_sha256 = target_object_sha256
         AND event.event_kind = 'REQUESTED'
     ) THEN
    RAISE EXCEPTION 'Catalog media quarantine move lacks its requested event';
  END IF;
  IF target_event_kind = 'REQUESTED' AND target_move_evidence IS NOT NULL THEN
    RAISE EXCEPTION 'Catalog media quarantine request must not contain move evidence';
  END IF;
  IF target_event_kind = 'MOVED' THEN
    IF jsonb_typeof(target_move_evidence) <> 'object'
       OR (SELECT count(*) FROM jsonb_object_keys(target_move_evidence)) <> 21
       OR target_move_evidence - ARRAY[
         'schemaVersion', 'status', 'runId', 'planSha256', 'objectSha256',
         'sourceObjectKey', 'quarantineObjectKey', 'sourceAbsent',
         'mediaRootDevice', 'destinationDevice', 'destinationInode',
         'destinationMode', 'destinationUid', 'destinationGid',
         'destinationLinkCount', 'destinationByteSize', 'destinationSha256',
         'finalApplyQuiescenceReceiptSha256', 'applyRunnerAttestationSha256',
         'applyRunnerReleaseManifestSha256', 'verifiedAt'
       ] <> '{}'::jsonb
       OR jsonb_typeof(target_move_evidence->'schemaVersion') <> 'number'
       OR target_move_evidence->>'schemaVersion' <> '1'
       OR jsonb_typeof(target_move_evidence->'status') <> 'string'
       OR target_move_evidence->>'status' <> 'MOVED_VERIFIED'
       OR jsonb_typeof(target_move_evidence->'runId') <> 'string'
       OR target_move_evidence->>'runId' <> target_run_id::text
       OR jsonb_typeof(target_move_evidence->'planSha256') <> 'string'
       OR target_move_evidence->>'planSha256' <> run_record.plan_sha256
       OR jsonb_typeof(target_move_evidence->'objectSha256') <> 'string'
       OR target_move_evidence->>'objectSha256' <> target_object_sha256
       OR jsonb_typeof(target_move_evidence->'sourceObjectKey') <> 'string'
       OR target_move_evidence->>'sourceObjectKey' <> candidate->>'sourceObjectKey'
       OR jsonb_typeof(target_move_evidence->'quarantineObjectKey') <> 'string'
       OR target_move_evidence->>'quarantineObjectKey' <> candidate->>'quarantineObjectKey'
       OR jsonb_typeof(target_move_evidence->'sourceAbsent') <> 'boolean'
       OR target_move_evidence->'sourceAbsent' <> 'true'::jsonb
       OR jsonb_typeof(target_move_evidence->'mediaRootDevice') <> 'string'
       OR target_move_evidence->>'mediaRootDevice' !~ '^[0-9]+$'
       OR jsonb_typeof(target_move_evidence->'destinationDevice') <> 'string'
       OR target_move_evidence->>'destinationDevice' <>
         target_move_evidence->>'mediaRootDevice'
       OR jsonb_typeof(target_move_evidence->'destinationInode') <> 'string'
       OR target_move_evidence->>'destinationInode' !~ '^[1-9][0-9]*$'
       OR jsonb_typeof(target_move_evidence->'destinationMode') <> 'string'
       OR target_move_evidence->>'destinationMode' <> '0600'
       OR jsonb_typeof(target_move_evidence->'destinationUid') <> 'number'
       OR target_move_evidence->>'destinationUid' !~ '^(0|[1-9][0-9]*)$'
       OR length(target_move_evidence->>'destinationUid') > 10
       OR (target_move_evidence->>'destinationUid')::bigint > 2147483647
       OR jsonb_typeof(target_move_evidence->'destinationGid') <> 'number'
       OR target_move_evidence->>'destinationGid' !~ '^(0|[1-9][0-9]*)$'
       OR length(target_move_evidence->>'destinationGid') > 10
       OR (target_move_evidence->>'destinationGid')::bigint > 2147483647
       OR jsonb_typeof(target_move_evidence->'destinationLinkCount') <> 'number'
       OR target_move_evidence->'destinationLinkCount' <> '1'::jsonb
       OR jsonb_typeof(target_move_evidence->'destinationByteSize') <> 'number'
       OR target_move_evidence->>'destinationByteSize' <> candidate->>'byteSize'
       OR jsonb_typeof(target_move_evidence->'destinationSha256') <> 'string'
       OR target_move_evidence->>'destinationSha256' <> target_object_sha256
       OR jsonb_typeof(target_move_evidence->'finalApplyQuiescenceReceiptSha256') <> 'string'
       OR target_move_evidence->>'finalApplyQuiescenceReceiptSha256' !~ '^[a-f0-9]{64}$'
       OR jsonb_typeof(target_move_evidence->'applyRunnerAttestationSha256') <> 'string'
       OR target_move_evidence->>'applyRunnerAttestationSha256' !~ '^[a-f0-9]{64}$'
       OR jsonb_typeof(target_move_evidence->'applyRunnerReleaseManifestSha256') <> 'string'
       OR target_move_evidence->>'applyRunnerReleaseManifestSha256' !~ '^[a-f0-9]{64}$'
       OR jsonb_typeof(target_move_evidence->'verifiedAt') <> 'string'
       OR target_move_evidence->>'verifiedAt' !~
         '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$' THEN
      RAISE EXCEPTION 'Catalog media quarantine move evidence is invalid';
    END IF;
    target_move_evidence_sha256 := catalog.canonical_json_sha256(target_move_evidence);
  END IF;

  INSERT INTO audit.events (
    actor_service, action, target_type, target_id, request_id, detail
  ) VALUES (
    'catalog-media-reconciliation',
    CASE target_event_kind
      WHEN 'REQUESTED' THEN 'catalog.media.quarantine.requested'
      WHEN 'MOVED' THEN 'catalog.media.quarantine.moved'
    END,
    'catalog.media_object',
    target_object_sha256,
    target_run_id,
    jsonb_build_object(
      'runId', target_run_id::text,
      'planSha256', run_record.plan_sha256,
      'sha256', target_object_sha256,
      'sourceObjectKey', candidate->>'sourceObjectKey',
      'quarantineObjectKey', candidate->>'quarantineObjectKey',
      'byteSize', (candidate->>'byteSize')::bigint,
      'provenanceStatus', candidate->>'provenanceStatus',
      'eventKind', target_event_kind::text,
      'moveEvidence', target_move_evidence,
      'moveEvidenceSha256', target_move_evidence_sha256
    )
  ) RETURNING id INTO target_audit_event_id;

  INSERT INTO catalog.media_quarantine_events (
    run_id, object_sha256, event_kind, source_object_key,
    quarantine_object_key, byte_size, provenance_status,
    move_evidence, move_evidence_sha256, audit_event_id
  ) VALUES (
    target_run_id,
    target_object_sha256,
    target_event_kind,
    candidate->>'sourceObjectKey',
    candidate->>'quarantineObjectKey',
    (candidate->>'byteSize')::bigint,
    candidate->>'provenanceStatus',
    target_move_evidence,
    target_move_evidence_sha256,
    target_audit_event_id
  );
  RETURN target_audit_event_id;
END;
$$;

CREATE OR REPLACE FUNCTION catalog.assert_media_quarantine_move_allowed(
  target_run_id uuid,
  target_object_sha256 text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, catalog
AS $$
DECLARE
  candidate jsonb;
BEGIN
  IF target_object_sha256 IS NULL OR target_object_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Catalog media quarantine digest is invalid';
  END IF;
  SELECT candidate_row.value
  INTO candidate
  FROM catalog.media_reconciliation_runs AS run,
       LATERAL jsonb_array_elements(run.plan->'quarantineCandidates') AS candidate_row(value)
  WHERE run.id = target_run_id
    AND candidate_row.value->>'sha256' = target_object_sha256
  FOR SHARE OF run;
  IF candidate IS NULL OR NOT EXISTS (
    SELECT 1 FROM catalog.media_quarantine_events AS event
    WHERE event.run_id = target_run_id
      AND event.object_sha256 = target_object_sha256
      AND event.event_kind = 'REQUESTED'
  ) THEN
    RAISE EXCEPTION 'Catalog media quarantine move is not exactly requested by its immutable plan';
  END IF;
  LOCK TABLE catalog.media_assets IN SHARE MODE;
  IF EXISTS (
    SELECT 1 FROM catalog.media_assets AS asset
    WHERE asset.sha256 = target_object_sha256
       OR asset.object_key = candidate->>'sourceObjectKey'
  ) THEN
    RAISE EXCEPTION 'Catalog media quarantine object has a database reference';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION catalog.record_media_reconciliation_plan(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION catalog.record_media_quarantine_event(
  uuid, text, catalog.media_quarantine_event_kind, jsonb
) FROM PUBLIC;
REVOKE ALL ON FUNCTION catalog.assert_media_quarantine_move_allowed(uuid, text) FROM PUBLIC;

COMMENT ON TABLE catalog.media_reconciliation_runs IS
  'Immutable, canonical plans binding a quiesced database and full media-root inventory.';
COMMENT ON TABLE catalog.media_quarantine_events IS
  'Append-only requested/moved evidence for reversible unreferenced Catalog-object quarantine.';
