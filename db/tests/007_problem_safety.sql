\set ON_ERROR_STOP on
BEGIN;

-- Historical proposal JSON remains readable, but canonical safety columns are retired.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='catalog' AND table_name='problems'
      AND column_name IN ('fall_zone','crashpad_count','sitpad_count')
  ) THEN
    RAISE EXCEPTION 'retired problem safety columns remain in canonical state';
  END IF;
END $$;

CREATE TEMP TABLE characteristic_fixture
  (LIKE catalog.entity_characteristics INCLUDING ALL);
INSERT INTO characteristic_fixture(
  entity_id,key,value_schema_version,resolution,payload,updated_by_proposal_id
) VALUES (
  gen_random_uuid(),'HIGHBALL',1,'DIRECT','{"heightMetres":6}'::jsonb,gen_random_uuid()
);

DO $$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    INSERT INTO characteristic_fixture(
      entity_id,key,value_schema_version,resolution,payload,updated_by_proposal_id
    ) SELECT entity_id,key,value_schema_version,resolution,payload,updated_by_proposal_id
      FROM characteristic_fixture LIMIT 1;
  EXCEPTION WHEN unique_violation THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'duplicate canonical characteristic was accepted'; END IF;
END $$;

CREATE TEMP TABLE rockdev_access_fixture
  (LIKE catalog.rockdev_access_features INCLUDING CONSTRAINTS);
INSERT INTO rockdev_access_fixture(
  entity_id,feature_kind,canonical_name,geometry,provenance,published_change
) VALUES (
  gen_random_uuid(),'PARKING','North parking',
  ST_SetSRID(ST_MakePoint(-9.14,38.72),4326),
  '{"source":"MANUAL"}'::jsonb,
  '{"entityKind":"ACCESS_FEATURE"}'::jsonb
);

DO $$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    INSERT INTO rockdev_access_fixture(
      entity_id,feature_kind,canonical_name,geometry,provenance,published_change
    ) VALUES (
      gen_random_uuid(),'PARKING','Invalid parking line',
      ST_SetSRID(ST_MakeLine(ST_MakePoint(-9.14,38.72),ST_MakePoint(-9.13,38.73)),4326),
      '{"source":"MANUAL"}'::jsonb,
      '{"entityKind":"ACCESS_FEATURE"}'::jsonb
    );
  EXCEPTION WHEN check_violation THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'parking with line geometry was accepted'; END IF;
END $$;

ROLLBACK;
