\set ON_ERROR_STOP on

-- The existing actor/proposal fixtures also prove V2 shapes use the same
-- version ledger and restricted writer, without another database harness.
BEGIN;
SET LOCAL ROLE rockdb_api_write;
INSERT INTO catalog.entities(id,kind,visibility,current_version) VALUES
  ('31000000-0000-4000-8000-000000000001','PLACE','MEMBERS',1),
  ('31000000-0000-4000-8000-000000000002','ROUTE','MEMBERS',1),
  ('31000000-0000-4000-8000-000000000003','ROUTE','MEMBERS',1),
  ('31000000-0000-4000-8000-000000000004','PITCH','MEMBERS',1),
  ('31000000-0000-4000-8000-000000000005','PITCH','MEMBERS',1);
INSERT INTO catalog.places(entity_id,place_kind,canonical_name) VALUES
  ('31000000-0000-4000-8000-000000000001','WALL','Route invariant wall');
INSERT INTO catalog.routes(entity_id,place_entity_id,route_type,canonical_name) VALUES
  ('31000000-0000-4000-8000-000000000002','31000000-0000-4000-8000-000000000001','MULTIPITCH','Long ridge'),
  ('31000000-0000-4000-8000-000000000003','31000000-0000-4000-8000-000000000001','SPORT','Short wall');
INSERT INTO catalog.pitches(entity_id,route_entity_id,pitch_number) VALUES
  ('31000000-0000-4000-8000-000000000004','31000000-0000-4000-8000-000000000002',1),
  ('31000000-0000-4000-8000-000000000005','31000000-0000-4000-8000-000000000002',2);
INSERT INTO catalog.entity_versions(entity_id,version,proposal_id,snapshot,snapshot_sha256,published_by)
SELECT id,1,'20000000-0000-4000-8000-000000000001','{"version":1}',
  catalog.canonical_json_sha256('{"version":1}'::jsonb),'10000000-0000-4000-8000-000000000002'
FROM catalog.entities WHERE id::text LIKE '31000000-%';
COMMIT;

DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM catalog.pitches WHERE canonical_name IS NOT NULL) THEN
    RAISE EXCEPTION 'unnamed pitch acquired a fabricated name';
  END IF;
  BEGIN
    UPDATE catalog.pitches SET route_entity_id='31000000-0000-4000-8000-000000000003'
    WHERE entity_id='31000000-0000-4000-8000-000000000004';
    RAISE EXCEPTION 'sport route accepted a pitch';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE catalog.routes SET route_type='SPORT' WHERE entity_id='31000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'route with pitches lost its multipitch kind';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE catalog.places SET place_kind='AREA' WHERE entity_id='31000000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'place with routes lost its climbing place kind';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE catalog.routes SET grade_value='6b' WHERE entity_id='31000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'grade without a system was accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE catalog.pitches SET pitch_number=1 WHERE entity_id='31000000-0000-4000-8000-000000000005';
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'duplicate pitch number was accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    DELETE FROM catalog.pitches WHERE entity_id='31000000-0000-4000-8000-000000000004';
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'pitch entity lost its typed shape';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE catalog.entities SET current_version=2 WHERE id='31000000-0000-4000-8000-000000000002';
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'route advanced without retained version history';
  EXCEPTION WHEN check_violation THEN NULL; END;
END;
$$;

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
