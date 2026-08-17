\set ON_ERROR_STOP on

BEGIN;

INSERT INTO iam.principals (id, kind)
VALUES ('21000000-0000-4000-8000-000000000001', 'USER');
INSERT INTO iam.users (id, status, display_name)
VALUES (
  '21000000-0000-4000-8000-000000000001',
  'ACTIVE',
  'Drawpile outbox database test operator'
);
INSERT INTO rockdev.development_sites (
  id, name, location, current_state, current_state_version,
  current_potential, source_kind, created_by
) VALUES (
  '21000000-0000-4000-8000-000000000010',
  'Drawpile outbox test site',
  ST_SetSRID(ST_Point(-9.12, 38.71), 4326),
  'SCOUTED', 1, 3, 'DIRECT',
  '21000000-0000-4000-8000-000000000001'
);
INSERT INTO rockdev.boulders (
  id, site_id, name, source_kind, created_by
) VALUES (
  '21000000-0000-4000-8000-000000000020',
  '21000000-0000-4000-8000-000000000010',
  'Drawpile outbox test boulder', 'DIRECT',
  '21000000-0000-4000-8000-000000000001'
);
INSERT INTO rockdev.photo_upload_intents (
  id, boulder_id, uploader_user_id, mutation_id, request_sha256,
  original_file_name, staged_object_key, expected_sha256,
  expected_byte_size, expected_mime_type, expected_width,
  expected_height, captured_at, expires_at, state, completed_at
) VALUES (
  '21000000-0000-4000-8000-000000000030',
  '21000000-0000-4000-8000-000000000020',
  '21000000-0000-4000-8000-000000000001',
  '21000000-0000-4000-8000-000000000031', repeat('1', 64),
  'drawpile.jpg', 'staged/rockdev/21000000-0000-4000-8000-000000000030',
  repeat('2', 64), 100, 'image/jpeg', 10, 10,
  clock_timestamp(), clock_timestamp() + interval '15 minutes',
  'COMPLETED', clock_timestamp()
);
INSERT INTO rockdev.photo_submissions (
  id, boulder_id, submitted_sha256, uploader_user_id,
  captured_at, source_kind, upload_intent_id
) VALUES (
  '21000000-0000-4000-8000-000000000040',
  '21000000-0000-4000-8000-000000000020', repeat('2', 64),
  '21000000-0000-4000-8000-000000000001', clock_timestamp(),
  'DIRECT', '21000000-0000-4000-8000-000000000030'
);
INSERT INTO rockdev.media_blobs (
  id, object_key, sha256, byte_size, mime_type, width, height, verified_at
) VALUES (
  '21000000-0000-4000-8000-000000000050',
  'sha256/22/2222222222222222222222222222222222222222222222222222222222222222',
  repeat('2', 64), 100, 'image/jpeg', 10, 10, clock_timestamp()
);
INSERT INTO rockdev.protected_photos (
  id, submission_id, blob_id, canonical_pixel_sha256,
  pixel_decoder_sha256, uploader_user_id
) VALUES (
  '21000000-0000-4000-8000-000000000060',
  '21000000-0000-4000-8000-000000000040',
  '21000000-0000-4000-8000-000000000050',
  repeat('3', 64), repeat('4', 64),
  '21000000-0000-4000-8000-000000000001'
);

SELECT rockdev.start_topo(
  '21000000-0000-4000-8000-000000000060',
  '21000000-0000-4000-8000-000000000001',
  repeat('3', 64)
) AS drawing_id
\gset drawing_

CREATE TEMP TABLE drawpile_test_context (
  drawing_id uuid NOT NULL,
  route_line_id uuid,
  route_result jsonb,
  policy_line_id uuid,
  recovery_line_id uuid
) ON COMMIT DROP;
INSERT INTO drawpile_test_context (drawing_id)
VALUES (:'drawing_drawing_id');

DO $test$
DECLARE
  target_drawing_id uuid := (SELECT drawing_id FROM drawpile_test_context);
BEGIN
  BEGIN
    INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
    VALUES ('drawpile.unsupported', target_drawing_id, '{}'::jsonb);
    RAISE EXCEPTION 'expected unsupported Drawpile namespace rejection';
  EXCEPTION WHEN OTHERS THEN
    IF position('unsupported Drawpile outbox topic' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

DO $test$
DECLARE
  target_drawing_id uuid := (SELECT drawing_id FROM drawpile_test_context);
  exact_payload jsonb;
BEGIN
  SELECT payload INTO STRICT exact_payload
  FROM rockdev.outbox
  WHERE topic = 'drawpile.document.provision'
    AND aggregate_id = target_drawing_id;
  BEGIN
    INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
    VALUES (
      'drawpile.document.provision', target_drawing_id,
      exact_payload || '{"unexpectedSecret":"must-not-persist"}'::jsonb
    );
    RAISE EXCEPTION 'expected provision extra-key rejection';
  EXCEPTION WHEN OTHERS THEN
    IF position('provision outbox payload does not match its document' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

DO $test$
DECLARE
  target_drawing_id uuid := (SELECT drawing_id FROM drawpile_test_context);
  exact_payload jsonb;
BEGIN
  SELECT payload INTO STRICT exact_payload
  FROM rockdev.outbox
  WHERE topic = 'drawpile.document.provision'
    AND aggregate_id = target_drawing_id;
  BEGIN
    INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
    VALUES (
      'drawpile.document.provision', target_drawing_id,
      jsonb_set(
        exact_payload,
        '{backgroundBlobSha256}',
        to_jsonb(repeat('f', 64))
      )
    );
    RAISE EXCEPTION 'expected provision background digest rejection';
  EXCEPTION WHEN OTHERS THEN
    IF position('provision outbox payload does not match its document' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

DO $test$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS procedure
    JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
    WHERE namespace.nspname = 'rockdev'
      AND procedure.prosecdef
      AND procedure.proname IN (
        'guard_drawpile_outbox_insert',
        'claim_next_drawpile_command',
        'fail_drawpile_command',
        'complete_drawpile_document_provision',
        'complete_drawpile_route_layer'
      )
      AND procedure.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']::text[]
  ) THEN
    RAISE EXCEPTION 'Drawpile worker definer search paths are not exact';
  END IF;
END;
$test$;

CREATE FUNCTION public.make_interval(secs integer)
RETURNS interval
LANGUAGE plpgsql
AS $hostile$
BEGIN
  RAISE EXCEPTION 'hostile public make_interval resolved';
END;
$hostile$;

SELECT outbox_id, idempotency_key, payload_sha256, attempt, claim_token
FROM rockdev.claim_next_drawpile_command(
  'drawpile.db-test-provision', 30, 3, 1, 10
)
\gset provision_

DROP FUNCTION public.make_interval(integer);

SELECT jsonb_build_object(
  'schemaVersion', 1,
  'status', 'succeeded',
  'commandTopic', 'drawpile.document.provision',
  'idempotencyKey', :'provision_idempotency_key',
  'payloadSha256', :'provision_payload_sha256',
  'drawingDocumentId', document.id,
  'sessionAlias', document.session_alias,
  'drawpileSessionUlid', '01j5a7b8c9d0e1f2g3h4jkmnpq',
  'photoLayerId', 1,
  'bootstrapContractSha256', document.bootstrap_contract_sha256,
  'backgroundBlobSha256', document.bootstrap_contract ->> 'backgroundBlobSha256',
  'backgroundPixelSha256', document.background_pixel_sha256,
  'adminDescriptionSha256', document.expected_admin_description_sha256,
  'resetThreshold', 0,
  'verification', jsonb_build_object(
    'serverRelease', '2.3.0',
    'protocolVersion', '25.1',
    'sessionHosted', true,
    'photoLayerName', 'PHOTO',
    'photoLayerBottom', true,
    'photoLayerLocked', true,
    'photoLayerWritePolicy', 'OPERATOR_ONLY',
    'routeLayerPolicy', 'AUTHENTICATED_ROUTE_BRUSH_ONLY',
    'automaticHistoryReset', false
  )
)::text AS result
FROM rockdev.drawing_documents AS document
WHERE document.id = :'drawing_drawing_id'
\gset provision_

SELECT completion_outcome::text AS outcome
FROM rockdev.complete_drawpile_document_provision(
  :'provision_outbox_id'::bigint,
  :'provision_idempotency_key',
  :'provision_payload_sha256',
  :'provision_attempt'::integer,
  'drawpile.db-test-provision',
  :'provision_claim_token'::uuid,
  '01j5a7b8c9d0e1f2g3h4jkmnpq',
  1,
  :'provision_result'::jsonb
)
\gset provision_complete_

DO $test$
BEGIN
  IF NOT EXISTS (
       SELECT 1 FROM rockdev.drawing_documents
       WHERE id = (SELECT drawing_id FROM drawpile_test_context)
         AND state = 'ACTIVE'
         AND drawpile_session_ulid = '01j5a7b8c9d0e1f2g3h4jkmnpq'
         AND drawpile_photo_layer_id = 1
     ) THEN
    RAISE EXCEPTION 'exact Drawpile document completion was not applied';
  END IF;
END;
$test$;

INSERT INTO rockdev.topo_lines (
  drawing_document_id, mutation_id, request_sha256, label,
  problem_name, created_by
) VALUES (
  :'drawing_drawing_id',
  '21000000-0000-4000-8000-000000000071', repeat('5', 64),
  U&'\200B', 'Zero-width label route',
  '21000000-0000-4000-8000-000000000001'
)
RETURNING id AS line_id, stable_code, semantic_layer_id
\gset route_
UPDATE drawpile_test_context SET route_line_id = :'route_line_id';

DO $test$
DECLARE
  target_drawing_id uuid := (SELECT drawing_id FROM drawpile_test_context);
  target_line rockdev.topo_lines%ROWTYPE;
BEGIN
  SELECT * INTO STRICT target_line
  FROM rockdev.topo_lines
  WHERE id = (SELECT route_line_id FROM drawpile_test_context);
  BEGIN
    INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
    VALUES (
      'drawpile.route_layer.create',
      target_drawing_id,
      jsonb_build_object(
        'drawingDocumentId', target_drawing_id,
        'lineId', target_line.id,
        'stableCode', target_line.stable_code,
        'semanticLayerId', target_line.semantic_layer_id,
        'label', target_line.label,
        'layerName', rockdev.drawpile_route_layer_name(
          target_line.stable_code, target_line.label
        ),
        'brushPolicy', target_line.brush_policy,
        'idempotencyKey', 'drawpile-layer:' || target_line.id::text,
        'unexpectedSecret', 'must-not-persist'
      )
    );
    RAISE EXCEPTION 'expected route-layer extra-key rejection';
  EXCEPTION WHEN OTHERS THEN
    IF position('route-layer outbox payload does not match its line' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
VALUES (
  'drawpile.route_layer.create',
  :'drawing_drawing_id',
  jsonb_build_object(
    'drawingDocumentId', :'drawing_drawing_id',
    'lineId', :'route_line_id',
    'stableCode', :'route_stable_code',
    'semanticLayerId', :'route_semantic_layer_id',
    'label', U&'\200B',
    'layerName', rockdev.drawpile_route_layer_name(:'route_stable_code', U&'\200B'),
    'brushPolicy', 'AUTHENTICATED_ROUTE_BRUSH_ONLY',
    'idempotencyKey', 'drawpile-layer:' || :'route_line_id'
  )
);

SELECT outbox_id, idempotency_key, payload_sha256, attempt, claim_token
FROM rockdev.claim_next_drawpile_command(
  'drawpile.db-test-route', 30, 3, 1, 10
)
\gset route_claim_

SELECT jsonb_build_object(
  'schemaVersion', 1,
  'status', 'succeeded',
  'commandTopic', 'drawpile.route_layer.create',
  'idempotencyKey', :'route_claim_idempotency_key',
  'payloadSha256', :'route_claim_payload_sha256',
  'drawingDocumentId', :'drawing_drawing_id',
  'drawpileSessionUlid', '01j5a7b8c9d0e1f2g3h4jkmnpq',
  'lineId', :'route_line_id',
  'semanticLayerId', :'route_semantic_layer_id',
  'stableCode', :'route_stable_code',
  'layerName', :'route_stable_code',
  'drawpileLayerId', 2,
  'verification', jsonb_build_object(
    'serverRelease', '2.3.0',
    'protocolVersion', '25.1',
    'layerIdUnique', true,
    'photoLayerUnchanged', true,
    'brushPolicy', 'AUTHENTICATED_ROUTE_BRUSH_ONLY',
    'structuralWritesOperatorOnly', true,
    'automaticHistoryReset', false
  )
)::text AS result
\gset route_claim_
UPDATE drawpile_test_context SET route_result = :'route_claim_result'::jsonb;

DO $test$
DECLARE
  target_execution rockdev.adapter_command_executions%ROWTYPE;
  target_claim rockdev.drawpile_command_events%ROWTYPE;
  target_line_id uuid := (SELECT route_line_id FROM drawpile_test_context);
  target_result jsonb := (SELECT route_result FROM drawpile_test_context);
BEGIN
  SELECT * INTO STRICT target_execution
  FROM rockdev.adapter_command_executions
  WHERE idempotency_key = 'drawpile-layer:' || target_line_id::text;
  SELECT * INTO STRICT target_claim
  FROM rockdev.drawpile_command_events
  WHERE idempotency_key = target_execution.idempotency_key
    AND kind = 'CLAIMED';
  BEGIN
    PERFORM * FROM rockdev.complete_drawpile_route_layer(
      target_execution.outbox_id,
      target_execution.idempotency_key,
      target_execution.payload_sha256,
      target_claim.attempt,
      target_claim.worker_instance_id,
      target_claim.claim_token,
      target_line_id,
      '01j5a7b8c9d0e1f2g3h4jkmnpq',
      2,
      target_result || '{"unexpected":true}'::jsonb
    );
    RAISE EXCEPTION 'expected exact completion result rejection';
  EXCEPTION WHEN OTHERS THEN
    IF position('result contract mismatch' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

SELECT completion_outcome::text AS outcome
FROM rockdev.complete_drawpile_route_layer(
  :'route_claim_outbox_id'::bigint,
  :'route_claim_idempotency_key',
  :'route_claim_payload_sha256',
  :'route_claim_attempt'::integer,
  'drawpile.db-test-route',
  :'route_claim_claim_token'::uuid,
  :'route_line_id'::uuid,
  '01j5a7b8c9d0e1f2g3h4jkmnpq',
  2,
  :'route_claim_result'::jsonb
)
\gset route_complete_

DO $test$
BEGIN
  IF rockdev.drawpile_route_layer_name('R000001', U&'\200B') <> 'R000001'
     OR NOT EXISTS (
       SELECT 1 FROM rockdev.topo_lines
       WHERE id = (SELECT route_line_id FROM drawpile_test_context)
         AND drawpile_layer_id = 2
     ) THEN
    RAISE EXCEPTION 'exact Drawpile route completion or canonical name failed';
  END IF;
  BEGIN
    UPDATE rockdev.outbox
    SET payload = payload || '{"legacyFallback":true}'::jsonb
    WHERE payload ->> 'lineId' = (
      SELECT route_line_id::text FROM drawpile_test_context
    );
    RAISE EXCEPTION 'expected Drawpile outbox identity immutability';
  EXCEPTION WHEN OTHERS THEN
    IF position('Drawpile outbox command identity is immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

-- Freeze retry policy on the first claim, then prove a rolling worker cannot
-- lower it and strand the command.
INSERT INTO rockdev.topo_lines (
  drawing_document_id, mutation_id, request_sha256, label,
  problem_name, created_by
) VALUES (
  :'drawing_drawing_id',
  '21000000-0000-4000-8000-000000000072', repeat('6', 64),
  'Policy route', 'Policy route',
  '21000000-0000-4000-8000-000000000001'
)
RETURNING id AS line_id, stable_code, semantic_layer_id
\gset policy_
UPDATE drawpile_test_context SET policy_line_id = :'policy_line_id';
INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
VALUES (
  'drawpile.route_layer.create', :'drawing_drawing_id',
  jsonb_build_object(
    'drawingDocumentId', :'drawing_drawing_id',
    'lineId', :'policy_line_id',
    'stableCode', :'policy_stable_code',
    'semanticLayerId', :'policy_semantic_layer_id',
    'label', 'Policy route',
    'layerName', rockdev.drawpile_route_layer_name(:'policy_stable_code', 'Policy route'),
    'brushPolicy', 'AUTHENTICATED_ROUTE_BRUSH_ONLY',
    'idempotencyKey', 'drawpile-layer:' || :'policy_line_id'
  )
);
SELECT outbox_id, idempotency_key, payload_sha256, attempt, claim_token
FROM rockdev.claim_next_drawpile_command('drawpile.db-policy-1', 30, 3, 1, 1)
\gset policy_claim_
SELECT rockdev.fail_drawpile_command(
  :'policy_claim_outbox_id'::bigint,
  :'policy_claim_idempotency_key',
  :'policy_claim_payload_sha256',
  :'policy_claim_attempt'::integer,
  'drawpile.db-policy-1',
  :'policy_claim_claim_token'::uuid,
  'agent_unavailable', true
);
UPDATE rockdev.adapter_command_executions
SET last_attempted_at = clock_timestamp() - interval '2 seconds'
WHERE idempotency_key = :'policy_claim_idempotency_key';
SELECT attempt
FROM rockdev.claim_next_drawpile_command('drawpile.db-policy-2', 30, 1, 1, 1)
\gset policy_retry_

DO $test$
BEGIN
  IF NOT EXISTS (
       SELECT 1 FROM rockdev.drawpile_command_controls
       WHERE idempotency_key = 'drawpile-layer:' || (
         SELECT policy_line_id::text FROM drawpile_test_context
       )
         AND max_attempts = 3
         AND current_attempt = 2
     ) THEN
    RAISE EXCEPTION 'Drawpile retry policy was not frozen across worker releases';
  END IF;
END;
$test$;

-- A final-attempt crash is replayable by immutable key, but a deterministic
-- recovery cap prevents an endless RUNNING lease loop.
SELECT rockdev.fail_drawpile_command(
  :'policy_claim_outbox_id'::bigint,
  :'policy_claim_idempotency_key',
  :'policy_claim_payload_sha256',
  2,
  'drawpile.db-policy-2',
  (
    SELECT current_claim_token FROM rockdev.drawpile_command_controls
    WHERE idempotency_key = :'policy_claim_idempotency_key'
  ),
  'command_contract_invalid', false
);

INSERT INTO rockdev.topo_lines (
  drawing_document_id, mutation_id, request_sha256, label,
  problem_name, created_by
) VALUES (
  :'drawing_drawing_id',
  '21000000-0000-4000-8000-000000000073', repeat('7', 64),
  'Recovery route', 'Recovery route',
  '21000000-0000-4000-8000-000000000001'
)
RETURNING id AS line_id, stable_code, semantic_layer_id
\gset recovery_
UPDATE drawpile_test_context SET recovery_line_id = :'recovery_line_id';
INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
VALUES (
  'drawpile.route_layer.create', :'drawing_drawing_id',
  jsonb_build_object(
    'drawingDocumentId', :'drawing_drawing_id',
    'lineId', :'recovery_line_id',
    'stableCode', :'recovery_stable_code',
    'semanticLayerId', :'recovery_semantic_layer_id',
    'label', 'Recovery route',
    'layerName', rockdev.drawpile_route_layer_name(:'recovery_stable_code', 'Recovery route'),
    'brushPolicy', 'AUTHENTICATED_ROUTE_BRUSH_ONLY',
    'idempotencyKey', 'drawpile-layer:' || :'recovery_line_id'
  )
);
SELECT idempotency_key
FROM rockdev.claim_next_drawpile_command('drawpile.db-recovery-0', 30, 1, 1, 1)
\gset recovery_claim_

DO $test$
DECLARE
  recovery_index integer;
  recovered_attempt integer;
  recovery_key text := 'drawpile-layer:' || (
    SELECT recovery_line_id::text FROM drawpile_test_context
  );
BEGIN
  FOR recovery_index IN 1..20 LOOP
    UPDATE rockdev.adapter_command_executions
    SET last_attempted_at = clock_timestamp() - interval '31 seconds'
    WHERE idempotency_key = recovery_key;
    SELECT attempt INTO STRICT recovered_attempt
    FROM rockdev.claim_next_drawpile_command(
      'drawpile.db-recovery-' || recovery_index::text, 30, 1, 1, 1
    );
    IF recovered_attempt <> 1 THEN
      RAISE EXCEPTION 'stale recovery exceeded its frozen attempt cap';
    END IF;
  END LOOP;
  UPDATE rockdev.adapter_command_executions
  SET last_attempted_at = clock_timestamp() - interval '31 seconds'
  WHERE idempotency_key = recovery_key;
  PERFORM * FROM rockdev.claim_next_drawpile_command(
    'drawpile.db-recovery-terminal', 30, 1, 1, 1
  );

  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.adapter_command_executions AS execution
    JOIN rockdev.drawpile_command_controls AS control
      ON control.idempotency_key = execution.idempotency_key
    WHERE execution.idempotency_key = recovery_key
      AND execution.state = 'FAILED'
      AND execution.attempts = 1
      AND execution.last_error = 'unexpected_failure'
      AND control.terminal
      AND control.stale_recovery_count = 20
  ) OR (
    SELECT count(*) FROM rockdev.drawpile_command_events
    WHERE idempotency_key = recovery_key
      AND kind = 'CLAIMED'
  ) <> 21 OR NOT EXISTS (
    SELECT 1 FROM audit.events
    WHERE action = 'rockdev.drawpile.command.recovery_exhausted'
      AND detail ->> 'idempotencyKey' = recovery_key
      AND (detail ->> 'companionLookupRequired')::boolean
  ) THEN
    RAISE EXCEPTION 'stale Drawpile recovery was not exactly capped and evidenced';
  END IF;
END;
$test$;

DO $test$
DECLARE
  route_key text := 'drawpile-layer:' || (
    SELECT route_line_id::text FROM drawpile_test_context
  );
BEGIN
  BEGIN
    DELETE FROM rockdev.drawpile_command_events
    WHERE idempotency_key = route_key;
    RAISE EXCEPTION 'expected Drawpile command evidence immutability';
  EXCEPTION WHEN OTHERS THEN
    IF position('drawpile_command_events rows are immutable' IN SQLERRM) = 0 THEN
      RAISE;
    END IF;
  END;
END;
$test$;

ROLLBACK;
