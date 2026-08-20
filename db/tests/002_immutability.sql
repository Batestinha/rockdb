\set ON_ERROR_STOP on

INSERT INTO catalog.actor_snapshots (
  provider_decision_id, topomare_user_id, display_name, provider_decision_sha256
) VALUES (
  '10000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000002',
  'Catalog test curator', repeat('a', 64)
);

DO $$
BEGIN
  BEGIN
    UPDATE catalog.actor_snapshots SET display_name = 'Mutated';
    RAISE EXCEPTION 'actor snapshot mutation unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$$;

WITH envelope(value) AS (
  VALUES (jsonb_build_object(
    'schemaVersion', 1,
    'sourceSystem', 'CLIMBING_INGEST',
    'sourceRecordId', 'db-test-source',
    'sourceVersion', 'v1',
    'idempotencyKey', 'db-test-idempotency',
    'submittedByUserId', '10000000-0000-4000-8000-000000000002',
    'changes', jsonb_build_array(jsonb_build_object(
      'entityKind', 'PLACE',
      'localRef', 'area-1',
      'placeKind', 'AREA',
      'name', 'Test Area',
      'aliases', jsonb_build_array(),
      'visibility', 'PUBLIC'
    )),
    'provenance', jsonb_build_array(jsonb_build_object(
      'kind', 'SOURCE_DOCUMENT',
      'reference', 'test-source'
    ))
  ))
)
INSERT INTO catalog.publication_proposals (
  id, source_system, source_record_id, source_version, idempotency_key,
  schema_version, submitted_by, submitted_authorization_decision_id,
  payload, payload_sha256
)
SELECT
  '20000000-0000-4000-8000-000000000001',
  'CLIMBING_INGEST', 'db-test-source', 'v1', 'db-test-idempotency',
  1, '10000000-0000-4000-8000-000000000002',
  '10000000-0000-4000-8000-000000000001', value,
  catalog.canonical_json_sha256(value)
FROM envelope;

DO $$
BEGIN
  BEGIN
    INSERT INTO catalog.publication_proposals (
      source_system, source_record_id, source_version, idempotency_key,
      schema_version, submitted_by, submitted_authorization_decision_id,
      state, payload, payload_sha256
    ) SELECT
      'CLIMBING_INGEST', 'invalid-initial-state', 'v1', 'invalid-initial-state',
      1, '10000000-0000-4000-8000-000000000002',
      '10000000-0000-4000-8000-000000000001', 'ACCEPTED', payload, payload_sha256
    FROM catalog.publication_proposals
    WHERE id = '20000000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'non-submitted initial proposal state unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE catalog.publication_proposals
    SET source_record_id = 'mutated'
    WHERE id = '20000000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'proposal mutation unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE catalog.publication_proposals
    SET state = 'ACCEPTED'
    WHERE id = '20000000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'receipt-free acceptance unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    TRUNCATE catalog.proposal_entity_links, catalog.proposal_decisions;
    RAISE EXCEPTION 'catalog history truncation unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$$;

INSERT INTO audit.events (
  actor_user_id, authorization_decision_id, action, target_type, target_id
) VALUES (
  '10000000-0000-4000-8000-000000000002',
  '10000000-0000-4000-8000-000000000001',
  'catalog.test.recorded', 'catalog.test', 'immutable'
);

DO $$
BEGIN
  BEGIN
    DELETE FROM audit.events WHERE target_id = 'immutable';
    RAISE EXCEPTION 'audit event deletion unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$$;
