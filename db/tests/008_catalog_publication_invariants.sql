\set ON_ERROR_STOP on

BEGIN;

INSERT INTO iam.principals (id, kind)
VALUES ('b0000000-0000-4000-8000-000000000001', 'USER');
INSERT INTO iam.users (id, status, display_name)
VALUES ('b0000000-0000-4000-8000-000000000001', 'ACTIVE', 'Catalog invariant curator');

INSERT INTO catalog.publication_proposals (
  id, source_system, source_record_id, source_version, idempotency_key,
  schema_version, submitted_by, payload, payload_sha256
) VALUES (
  'b0000000-0000-4000-8000-000000000002',
  'CLIMBING_INGEST', 'candidate-one', 'review:1', 'candidate-one:review:1',
  1, 'b0000000-0000-4000-8000-000000000001', '{"schemaVersion":1}', repeat('a', 64)
);

DO $test$
BEGIN
  BEGIN
    UPDATE catalog.publication_proposals
    SET payload = '{"schemaVersion":2}'
    WHERE id = 'b0000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'expected immutable proposal rejection';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM = 'expected immutable proposal rejection' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    UPDATE catalog.publication_proposals
    SET state = 'ACCEPTED'
    WHERE id = 'b0000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'expected accepted proposal without receipt rejection';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM = 'expected accepted proposal without receipt rejection' THEN
      RAISE;
    END IF;
  END;
END;
$test$;

INSERT INTO catalog.entities (id, kind, visibility, current_version)
VALUES
  ('b0000000-0000-4000-8000-000000000010', 'PLACE', 'MEMBERS', 1),
  ('b0000000-0000-4000-8000-000000000011', 'PLACE', 'MEMBERS', 1),
  ('b0000000-0000-4000-8000-000000000012', 'PLACE', 'MEMBERS', 1),
  ('b0000000-0000-4000-8000-000000000013', 'PLACE', 'MEMBERS', 1),
  ('b0000000-0000-4000-8000-000000000014', 'PROBLEM', 'MEMBERS', 1);
INSERT INTO catalog.places (entity_id, place_kind, parent_entity_id, canonical_name)
VALUES
  ('b0000000-0000-4000-8000-000000000010', 'AREA', NULL, 'Invariant area'),
  ('b0000000-0000-4000-8000-000000000011', 'CRAG', 'b0000000-0000-4000-8000-000000000010', 'Invariant crag'),
  ('b0000000-0000-4000-8000-000000000012', 'SECTOR', 'b0000000-0000-4000-8000-000000000011', 'Invariant sector'),
  ('b0000000-0000-4000-8000-000000000013', 'BOULDER', 'b0000000-0000-4000-8000-000000000012', 'Invariant boulder');
INSERT INTO catalog.problems (entity_id, boulder_entity_id, canonical_name)
VALUES (
  'b0000000-0000-4000-8000-000000000014',
  'b0000000-0000-4000-8000-000000000013',
  'Invariant problem'
);

DO $test$
BEGIN
  BEGIN
    INSERT INTO catalog.entities (id, kind, visibility, current_version)
    VALUES ('b0000000-0000-4000-8000-000000000015', 'PROBLEM', 'MEMBERS', 1);
    INSERT INTO catalog.problems (entity_id, boulder_entity_id, canonical_name)
    VALUES (
      'b0000000-0000-4000-8000-000000000015',
      'b0000000-0000-4000-8000-000000000010',
      'Invalid area problem'
    );
    RAISE EXCEPTION 'expected non-boulder problem rejection';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM = 'expected non-boulder problem rejection' THEN
      RAISE;
    END IF;
  END;


  BEGIN
    INSERT INTO catalog.places (entity_id, place_kind, canonical_name)
    VALUES (
      'b0000000-0000-4000-8000-000000000014',
      'BOULDER',
      'Typed against a problem entity'
    );
    RAISE EXCEPTION 'expected typed entity kind rejection';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM = 'expected typed entity kind rejection' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    UPDATE catalog.places
    SET place_kind = 'SECTOR'
    WHERE entity_id = 'b0000000-0000-4000-8000-000000000013';
    RAISE EXCEPTION 'expected referenced boulder kind rejection';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM = 'expected referenced boulder kind rejection' THEN
      RAISE;
    END IF;
  END;
END;
$test$;

INSERT INTO catalog.source_references (
  entity_id, source_system, source_record_id, source_entity_ref,
  source_version, linked_by_proposal_id
) VALUES (
  'b0000000-0000-4000-8000-000000000013',
  'CLIMBING_INGEST', 'candidate-one', 'boulder-one', 'review:1',
  'b0000000-0000-4000-8000-000000000002'
);
INSERT INTO catalog.source_observations (
  entity_id, proposal_id, source_system, source_record_id,
  source_entity_ref, source_version, observed_by
) VALUES (
  'b0000000-0000-4000-8000-000000000013',
  'b0000000-0000-4000-8000-000000000002',
  'CLIMBING_INGEST', 'candidate-one', 'boulder-one', 'review:1',
  'b0000000-0000-4000-8000-000000000001'
);
INSERT INTO catalog.proposal_decisions (
  id, proposal_id, decision, decided_by, reason
) VALUES (
  'b0000000-0000-4000-8000-000000000020',
  'b0000000-0000-4000-8000-000000000002',
  'CREATE', 'b0000000-0000-4000-8000-000000000001', 'catalog invariant test'
);
INSERT INTO catalog.entity_versions (
  entity_id, version, proposal_id, snapshot, snapshot_sha256, published_by
) VALUES (
  'b0000000-0000-4000-8000-000000000013', 1,
  'b0000000-0000-4000-8000-000000000002', '{"version":1}', repeat('b', 64),
  'b0000000-0000-4000-8000-000000000001'
);
INSERT INTO catalog.proposal_entity_links (
  proposal_id, source_entity_ref, entity_id, decision_id
) VALUES (
  'b0000000-0000-4000-8000-000000000002', 'boulder-one',
  'b0000000-0000-4000-8000-000000000013',
  'b0000000-0000-4000-8000-000000000020'
);

DO $test$
BEGIN
  BEGIN
    UPDATE catalog.source_references
    SET source_version = 'review:2'
    WHERE source_record_id = 'candidate-one';
    RAISE EXCEPTION 'expected immutable source reference rejection';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM = 'expected immutable source reference rejection' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    DELETE FROM catalog.source_observations
    WHERE source_record_id = 'candidate-one';
    RAISE EXCEPTION 'expected immutable source observation rejection';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM = 'expected immutable source observation rejection' THEN
      RAISE;
    END IF;
  END;


  BEGIN
    UPDATE catalog.proposal_decisions
    SET reason = 'tampered decision'
    WHERE id = 'b0000000-0000-4000-8000-000000000020';
    RAISE EXCEPTION 'expected immutable proposal decision rejection';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM = 'expected immutable proposal decision rejection' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    DELETE FROM catalog.entity_versions
    WHERE entity_id = 'b0000000-0000-4000-8000-000000000013';
    RAISE EXCEPTION 'expected immutable entity version rejection';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM = 'expected immutable entity version rejection' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    UPDATE catalog.proposal_entity_links
    SET source_entity_ref = 'tampered-link'
    WHERE proposal_id = 'b0000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'expected immutable proposal link rejection';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM = 'expected immutable proposal link rejection' THEN
      RAISE;
    END IF;
  END;
END;
$test$;

INSERT INTO catalog.publication_receipts (
  proposal_id, request_sha256, result, result_sha256, published_by
) VALUES (
  'b0000000-0000-4000-8000-000000000002', repeat('c', 64),
  '{"proposalId":"b0000000-0000-4000-8000-000000000002","entities":[]}',
  repeat('d', 64), 'b0000000-0000-4000-8000-000000000001'
);
UPDATE catalog.publication_proposals
SET state = 'ACCEPTED'
WHERE id = 'b0000000-0000-4000-8000-000000000002';

DO $test$
BEGIN
  BEGIN
    UPDATE catalog.publication_receipts
    SET request_sha256 = repeat('e', 64)
    WHERE proposal_id = 'b0000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'expected immutable publication receipt rejection';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM = 'expected immutable publication receipt rejection' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    UPDATE catalog.publication_proposals
    SET state = 'SUBMITTED'
    WHERE id = 'b0000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'expected terminal proposal transition rejection';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM = 'expected terminal proposal transition rejection' THEN
      RAISE;
    END IF;
  END;
END;
$test$;

UPDATE catalog.places
SET parent_entity_id = 'b0000000-0000-4000-8000-000000000011'
WHERE entity_id = 'b0000000-0000-4000-8000-000000000010';
UPDATE catalog.places
SET parent_entity_id = NULL
WHERE entity_id = 'b0000000-0000-4000-8000-000000000011';
SET CONSTRAINTS catalog.catalog_place_hierarchy_acyclic IMMEDIATE;
SET CONSTRAINTS catalog.catalog_place_hierarchy_acyclic DEFERRED;

DO $test$
BEGIN
  BEGIN
    UPDATE catalog.places
    SET parent_entity_id = 'b0000000-0000-4000-8000-000000000011'
    WHERE entity_id = 'b0000000-0000-4000-8000-000000000010';
    UPDATE catalog.places
    SET parent_entity_id = 'b0000000-0000-4000-8000-000000000010'
    WHERE entity_id = 'b0000000-0000-4000-8000-000000000011';
    SET CONSTRAINTS catalog.catalog_place_hierarchy_acyclic IMMEDIATE;
    RAISE EXCEPTION 'expected catalog hierarchy cycle rejection';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM = 'expected catalog hierarchy cycle rejection' THEN
      RAISE;
    END IF;
  END;
END;
$test$;

ROLLBACK;
