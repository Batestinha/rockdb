CREATE TYPE catalog.media_quarantine_event_kind AS ENUM ('REQUESTED', 'MOVED');

CREATE TABLE catalog.media_reconciliation_runs (
  id uuid PRIMARY KEY,
  source_commit text NOT NULL CHECK (source_commit ~ '^[a-f0-9]{40}$'),
  release_manifest_sha256 text NOT NULL CHECK (release_manifest_sha256 ~ '^[a-f0-9]{64}$'),
  captured_at timestamptz NOT NULL,
  backup_epoch_id uuid NOT NULL,
  database_backup_manifest_sha256 text NOT NULL CHECK (
    database_backup_manifest_sha256 ~ '^[a-f0-9]{64}$'
  ),
  media_backup_manifest_sha256 text NOT NULL CHECK (
    media_backup_manifest_sha256 ~ '^[a-f0-9]{64}$'
  ),
  operator_image_id text NOT NULL CHECK (operator_image_id ~ '^sha256:[a-f0-9]{64}$'),
  quiescence_receipt_sha256 text NOT NULL CHECK (
    quiescence_receipt_sha256 ~ '^[a-f0-9]{64}$'
  ),
  pixel_decoder_sha256 text NOT NULL CHECK (pixel_decoder_sha256 ~ '^[a-f0-9]{64}$'),
  plan jsonb NOT NULL CHECK (jsonb_typeof(plan) = 'object'),
  plan_sha256 text NOT NULL UNIQUE CHECK (
    plan_sha256 ~ '^[a-f0-9]{64}$'
    AND plan_sha256 = catalog.canonical_json_sha256(plan)
  ),
  quarantine_candidate_count integer NOT NULL CHECK (
    quarantine_candidate_count BETWEEN 0 AND 100000
  ),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  audit_event_id bigint NOT NULL UNIQUE REFERENCES audit.events(id) ON DELETE RESTRICT
);

CREATE TABLE catalog.media_quarantine_events (
  run_id uuid NOT NULL REFERENCES catalog.media_reconciliation_runs(id) ON DELETE RESTRICT,
  object_sha256 text NOT NULL CHECK (object_sha256 ~ '^[a-f0-9]{64}$'),
  event_kind catalog.media_quarantine_event_kind NOT NULL,
  source_object_key text NOT NULL CHECK (
    source_object_key = 'catalog/sha256/' || left(object_sha256, 2) || '/' || object_sha256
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

CREATE FUNCTION catalog.record_media_reconciliation_plan(target_plan jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, catalog, audit
AS $$
DECLARE
  target_run_id uuid;
  target_backup_epoch_id uuid;
  target_captured_at timestamptz;
  target_plan_sha256 text;
  target_audit_event_id bigint;
  candidate_count integer;
BEGIN
  IF target_plan IS NULL
     OR jsonb_typeof(target_plan) <> 'object'
     OR jsonb_typeof(target_plan->'schemaVersion') <> 'number'
     OR target_plan->>'schemaVersion' <> '1'
     OR jsonb_typeof(target_plan->'status') <> 'string'
     OR target_plan->>'status' <> 'READY'
     OR target_plan - ARRAY[
       'schemaVersion', 'status', 'runId', 'capturedAt', 'sourceCommit',
       'releaseManifestSha256', 'backupEpochId',
       'databaseBackupManifestSha256', 'mediaBackupManifestSha256',
       'operatorImageId', 'quiescenceReceiptSha256', 'pixelDecoderSha256',
       'quarantineCandidates'
     ] <> '{}'::jsonb
     OR (SELECT count(*) FROM jsonb_object_keys(target_plan)) <> 13
     OR jsonb_typeof(target_plan->'quarantineCandidates') <> 'array' THEN
    RAISE EXCEPTION 'catalog media reconciliation plan shape is invalid';
  END IF;
  BEGIN
    target_run_id := (target_plan->>'runId')::uuid;
    target_backup_epoch_id := (target_plan->>'backupEpochId')::uuid;
    target_captured_at := (target_plan->>'capturedAt')::timestamptz;
  EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
    RAISE EXCEPTION 'catalog media reconciliation identity is invalid';
  END;
  IF target_plan->>'runId' <> target_run_id::text
     OR target_plan->>'backupEpochId' <> target_backup_epoch_id::text
     OR jsonb_typeof(target_plan->'runId') <> 'string'
     OR jsonb_typeof(target_plan->'capturedAt') <> 'string'
     OR jsonb_typeof(target_plan->'sourceCommit') <> 'string'
     OR jsonb_typeof(target_plan->'releaseManifestSha256') <> 'string'
     OR jsonb_typeof(target_plan->'backupEpochId') <> 'string'
     OR jsonb_typeof(target_plan->'databaseBackupManifestSha256') <> 'string'
     OR jsonb_typeof(target_plan->'mediaBackupManifestSha256') <> 'string'
     OR jsonb_typeof(target_plan->'operatorImageId') <> 'string'
     OR jsonb_typeof(target_plan->'quiescenceReceiptSha256') <> 'string'
     OR jsonb_typeof(target_plan->'pixelDecoderSha256') <> 'string'
     OR target_plan->>'capturedAt' !~
       '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
     OR target_plan->>'sourceCommit' !~ '^[a-f0-9]{40}$'
     OR target_plan->>'releaseManifestSha256' !~ '^[a-f0-9]{64}$'
     OR target_plan->>'databaseBackupManifestSha256' !~ '^[a-f0-9]{64}$'
     OR target_plan->>'mediaBackupManifestSha256' !~ '^[a-f0-9]{64}$'
     OR target_plan->>'operatorImageId' !~ '^sha256:[a-f0-9]{64}$'
     OR target_plan->>'quiescenceReceiptSha256' !~ '^[a-f0-9]{64}$'
     OR target_plan->>'pixelDecoderSha256' !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'catalog media reconciliation evidence is invalid';
  END IF;
  candidate_count := jsonb_array_length(target_plan->'quarantineCandidates');
  IF candidate_count > 100000 OR EXISTS (
    SELECT 1
    FROM jsonb_array_elements(target_plan->'quarantineCandidates') AS candidate(value)
    WHERE jsonb_typeof(candidate.value) <> 'object'
       OR candidate.value - ARRAY[
         'sha256', 'sourceObjectKey', 'quarantineObjectKey', 'byteSize',
         'provenanceStatus', 'copyLedger'
       ] <> '{}'::jsonb
       OR (SELECT count(*) FROM jsonb_object_keys(candidate.value)) <> 6
       OR jsonb_typeof(candidate.value->'sha256') <> 'string'
       OR jsonb_typeof(candidate.value->'sourceObjectKey') <> 'string'
       OR jsonb_typeof(candidate.value->'quarantineObjectKey') <> 'string'
       OR jsonb_typeof(candidate.value->'byteSize') <> 'number'
       OR jsonb_typeof(candidate.value->'provenanceStatus') <> 'string'
       OR candidate.value->>'sha256' !~ '^[a-f0-9]{64}$'
       OR candidate.value->>'sourceObjectKey' <>
         'catalog/sha256/' || left(candidate.value->>'sha256', 2) || '/' ||
         candidate.value->>'sha256'
       OR candidate.value->>'quarantineObjectKey' <>
         'catalog-quarantine/' || target_run_id::text || '/sha256/' ||
         left(candidate.value->>'sha256', 2) || '/' || candidate.value->>'sha256'
       OR candidate.value->>'byteSize' !~ '^[1-9][0-9]*$'
       OR (candidate.value->>'byteSize')::numeric > 9007199254740991
       OR candidate.value->>'provenanceStatus' NOT IN (
         'COMPLETE_UNCHECKPOINTED_COPY_LEDGER', 'UNBOUND_DISCOVERED'
       )
       OR jsonb_typeof(candidate.value->'copyLedger') <> 'array'
       OR jsonb_array_length(candidate.value->'copyLedger') > 10000
       OR (
         (candidate.value->>'provenanceStatus' = 'COMPLETE_UNCHECKPOINTED_COPY_LEDGER') <>
         (jsonb_array_length(candidate.value->'copyLedger') > 0)
       )
       OR EXISTS (
         SELECT 1
         FROM jsonb_array_elements(candidate.value->'copyLedger') AS ledger(value)
         WHERE jsonb_typeof(ledger.value) <> 'object'
            OR ledger.value - ARRAY['requestId', 'requestSha256', 'receiptSha256'] <> '{}'::jsonb
            OR (SELECT count(*) FROM jsonb_object_keys(ledger.value)) <> 3
            OR jsonb_typeof(ledger.value->'requestId') <> 'string'
            OR jsonb_typeof(ledger.value->'requestSha256') <> 'string'
            OR jsonb_typeof(ledger.value->'receiptSha256') <> 'string'
            OR ledger.value->>'requestId' !~
              '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
            OR ledger.value->>'requestSha256' !~ '^[a-f0-9]{64}$'
            OR ledger.value->>'receiptSha256' !~ '^[a-f0-9]{64}$'
       )
       OR (
         SELECT count(DISTINCT ledger.value->>'requestId')
         FROM jsonb_array_elements(candidate.value->'copyLedger') AS ledger(value)
       ) <> jsonb_array_length(candidate.value->'copyLedger')
  ) OR (
    SELECT count(DISTINCT candidate.value->>'sha256')
    FROM jsonb_array_elements(target_plan->'quarantineCandidates') AS candidate(value)
  ) <> candidate_count OR (
    SELECT count(*)
    FROM jsonb_array_elements(target_plan->'quarantineCandidates') AS candidate(value),
         jsonb_array_elements(candidate.value->'copyLedger') AS ledger(value)
  ) <> (
    SELECT count(DISTINCT ledger.value->>'requestId')
    FROM jsonb_array_elements(target_plan->'quarantineCandidates') AS candidate(value),
         jsonb_array_elements(candidate.value->'copyLedger') AS ledger(value)
  ) THEN
    RAISE EXCEPTION 'catalog media reconciliation candidates are invalid';
  END IF;
  target_plan_sha256 := catalog.canonical_json_sha256(target_plan);
  IF EXISTS (SELECT 1 FROM catalog.media_reconciliation_runs WHERE id = target_run_id) THEN
    IF NOT EXISTS (
      SELECT 1 FROM catalog.media_reconciliation_runs
      WHERE id = target_run_id AND plan_sha256 = target_plan_sha256
    ) THEN
      RAISE EXCEPTION 'reconciliation run ID conflicts with retained plan';
    END IF;
    RETURN target_run_id;
  END IF;
  INSERT INTO audit.events (
    actor_service, action, target_type, target_id, detail
  ) VALUES (
    'catalog-media-reconciliation',
    'catalog.media.reconciliation.plan_recorded',
    'catalog.media_reconciliation_run',
    target_run_id::text,
    jsonb_build_object('planSha256', target_plan_sha256)
  ) RETURNING id INTO target_audit_event_id;
  INSERT INTO catalog.media_reconciliation_runs (
    id, source_commit, release_manifest_sha256, captured_at, backup_epoch_id,
    database_backup_manifest_sha256, media_backup_manifest_sha256,
    operator_image_id, quiescence_receipt_sha256, pixel_decoder_sha256,
    plan, plan_sha256, quarantine_candidate_count, audit_event_id
  ) VALUES (
    target_run_id, target_plan->>'sourceCommit', target_plan->>'releaseManifestSha256',
    target_captured_at, target_backup_epoch_id,
    target_plan->>'databaseBackupManifestSha256',
    target_plan->>'mediaBackupManifestSha256', target_plan->>'operatorImageId',
    target_plan->>'quiescenceReceiptSha256', target_plan->>'pixelDecoderSha256',
    target_plan, target_plan_sha256, candidate_count, target_audit_event_id
  );
  RETURN target_run_id;
END;
$$;

CREATE FUNCTION catalog.record_media_quarantine_event(
  target_run_id uuid,
  target_object_sha256 text,
  target_event_kind catalog.media_quarantine_event_kind,
  target_move_evidence jsonb DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, catalog, audit
AS $$
DECLARE
  candidate jsonb;
  expected_copy_request_ids jsonb;
  target_audit_event_id bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('catalog.media-assets-reconciliation.v1', 0)
  );
  SELECT value INTO candidate
  FROM catalog.media_reconciliation_runs AS run,
       jsonb_array_elements(run.plan->'quarantineCandidates') AS entry(value)
  WHERE run.id = target_run_id AND entry.value->>'sha256' = target_object_sha256;
  IF candidate IS NULL THEN RAISE EXCEPTION 'object is not in the sealed reconciliation plan'; END IF;
  SELECT coalesce(jsonb_agg(ledger.value->>'requestId' ORDER BY ledger.value->>'requestId'), '[]'::jsonb)
  INTO expected_copy_request_ids
  FROM jsonb_array_elements(candidate->'copyLedger') AS ledger(value);
  IF target_event_kind = 'MOVED' AND (
    target_move_evidence IS NULL
    OR jsonb_typeof(target_move_evidence) <> 'object'
    OR target_move_evidence - ARRAY[
      'schemaVersion', 'runId', 'sha256', 'sourceObjectKey', 'quarantineObjectKey',
      'byteSize', 'quarantinedCopyRequestIds', 'recoveredAfterDatabaseRollback', 'movedAt'
    ] <> '{}'::jsonb
    OR (SELECT count(*) FROM jsonb_object_keys(target_move_evidence)) <> 9
    OR jsonb_typeof(target_move_evidence->'schemaVersion') <> 'number'
    OR target_move_evidence->>'schemaVersion' <> '1'
    OR target_move_evidence->>'runId' <> target_run_id::text
    OR target_move_evidence->>'sha256' <> target_object_sha256
    OR target_move_evidence->>'sourceObjectKey' <> candidate->>'sourceObjectKey'
    OR target_move_evidence->>'quarantineObjectKey' <> candidate->>'quarantineObjectKey'
    OR jsonb_typeof(target_move_evidence->'byteSize') <> 'number'
    OR target_move_evidence->>'byteSize' <> candidate->>'byteSize'
    OR target_move_evidence->'quarantinedCopyRequestIds' <> expected_copy_request_ids
    OR jsonb_typeof(target_move_evidence->'recoveredAfterDatabaseRollback') <> 'boolean'
    OR target_move_evidence->>'movedAt' !~
      '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
  ) THEN
    RAISE EXCEPTION 'quarantine move evidence is not sealed-plan-bound';
  END IF;
  IF EXISTS (SELECT 1 FROM catalog.media_assets WHERE sha256 = target_object_sha256) THEN
    RAISE EXCEPTION 'referenced catalog media cannot be quarantined';
  END IF;
  IF target_event_kind = 'MOVED' AND NOT EXISTS (
    SELECT 1 FROM catalog.media_quarantine_events
    WHERE run_id = target_run_id AND object_sha256 = target_object_sha256
      AND event_kind = 'REQUESTED'
  ) THEN
    RAISE EXCEPTION 'quarantine move requires a recorded request';
  END IF;
  IF EXISTS (
    SELECT 1 FROM catalog.media_quarantine_events
    WHERE run_id = target_run_id AND object_sha256 = target_object_sha256
      AND event_kind = target_event_kind
  ) THEN
    IF target_event_kind = 'MOVED' AND NOT EXISTS (
      SELECT 1 FROM catalog.media_quarantine_events
      WHERE run_id = target_run_id AND object_sha256 = target_object_sha256
        AND event_kind = target_event_kind
        AND move_evidence_sha256 = catalog.canonical_json_sha256(target_move_evidence)
    ) THEN
      RAISE EXCEPTION 'quarantine move evidence conflicts with retained event';
    END IF;
    RETURN;
  END IF;
  INSERT INTO audit.events (
    actor_service, action, target_type, target_id, detail
  ) VALUES (
    'catalog-media-reconciliation',
    CASE target_event_kind
      WHEN 'REQUESTED' THEN 'catalog.media.quarantine.requested'
      ELSE 'catalog.media.quarantine.moved'
    END,
    'catalog.media_object', target_object_sha256,
    jsonb_build_object('runId', target_run_id)
  ) RETURNING id INTO target_audit_event_id;
  INSERT INTO catalog.media_quarantine_events (
    run_id, object_sha256, event_kind, source_object_key,
    quarantine_object_key, byte_size, provenance_status,
    move_evidence, move_evidence_sha256, audit_event_id
  ) VALUES (
    target_run_id, target_object_sha256, target_event_kind,
    candidate->>'sourceObjectKey', candidate->>'quarantineObjectKey',
    (candidate->>'byteSize')::bigint, candidate->>'provenanceStatus',
    target_move_evidence,
    CASE WHEN target_move_evidence IS NULL THEN NULL
         ELSE catalog.canonical_json_sha256(target_move_evidence) END,
    target_audit_event_id
  );
END;
$$;

CREATE TRIGGER catalog_media_reconciliation_run_immutable
BEFORE UPDATE OR DELETE ON catalog.media_reconciliation_runs
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_media_reconciliation_run_reject_truncate
BEFORE TRUNCATE ON catalog.media_reconciliation_runs
FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_media_quarantine_event_immutable
BEFORE UPDATE OR DELETE ON catalog.media_quarantine_events
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_media_quarantine_event_reject_truncate
BEFORE TRUNCATE ON catalog.media_quarantine_events
FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();

REVOKE ALL ON FUNCTION catalog.record_media_reconciliation_plan(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION catalog.record_media_quarantine_event(
  uuid, text, catalog.media_quarantine_event_kind, jsonb
) FROM PUBLIC;
