\set ON_ERROR_STOP on

DO $$
BEGIN
  IF catalog.canonical_json('{"tiny": 0.0000001, "huge": 1000000000000000000000}'::jsonb)
     <> '{"huge":1000000000000000000000,"tiny":0.0000001}' THEN
    RAISE EXCEPTION 'database canonical JSON differs from the contract number form';
  END IF;
END;
$$;

BEGIN;
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO catalog.entities (id, kind, visibility, current_version) VALUES
  ('30000000-0000-4000-8000-000000000001', 'PLACE', 'PUBLIC', 1),
  ('30000000-0000-4000-8000-000000000002', 'PLACE', 'PUBLIC', 1);
INSERT INTO catalog.places (entity_id, place_kind, parent_entity_id, canonical_name) VALUES
  ('30000000-0000-4000-8000-000000000001', 'AREA', NULL, 'Invariant Area'),
  ('30000000-0000-4000-8000-000000000002', 'BOULDER',
   '30000000-0000-4000-8000-000000000001', 'Invariant Boulder');
INSERT INTO catalog.entity_versions (
  entity_id, version, proposal_id, snapshot, snapshot_sha256, published_by
) VALUES
  (
    '30000000-0000-4000-8000-000000000001', 1,
    '20000000-0000-4000-8000-000000000001', '{"version":1}',
    catalog.canonical_json_sha256('{"version":1}'::jsonb),
    '10000000-0000-4000-8000-000000000002'
  ),
  (
    '30000000-0000-4000-8000-000000000002', 1,
    '20000000-0000-4000-8000-000000000001', '{"version":1}',
    catalog.canonical_json_sha256('{"version":1}'::jsonb),
    '10000000-0000-4000-8000-000000000002'
  );
COMMIT;

DO $$
BEGIN
  BEGIN
    DELETE FROM catalog.places
    WHERE entity_id = '30000000-0000-4000-8000-000000000002';
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'typed entity deletion unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE catalog.entities SET current_version = 2
    WHERE id = '30000000-0000-4000-8000-000000000001';
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'missing current version unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE catalog.places
    SET parent_entity_id = '30000000-0000-4000-8000-000000000002'
    WHERE entity_id = '30000000-0000-4000-8000-000000000001';
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'cyclic place hierarchy unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE catalog.places
    SET entity_id = '30000000-0000-4000-8000-000000000003'
    WHERE entity_id = '30000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'typed entity identity mutation unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$$;
