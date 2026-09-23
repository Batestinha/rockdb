-- Generic, versioned characteristics and Rockdev-authored member access.
-- Proposal V2 tables/codecs remain immutable historical evidence.

CREATE TABLE catalog.entity_characteristics (
  entity_id uuid NOT NULL REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  key text NOT NULL CHECK (length(key) BETWEEN 1 AND 100 AND key ~ '^[A-Z][A-Z0-9_]*$'),
  value_schema_version integer NOT NULL CHECK (value_schema_version > 0),
  resolution text NOT NULL CHECK (resolution IN ('DIRECT','DERIVED')),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object'
    AND octet_length(convert_to(payload::text,'UTF8')) <= 16384),
  updated_by_proposal_id uuid NOT NULL REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(entity_id,key)
);
CREATE INDEX catalog_entity_characteristics_key_rating_idx
  ON catalog.entity_characteristics(key,(payload->>'rating'));
CREATE INDEX catalog_entity_characteristics_payload_idx
  ON catalog.entity_characteristics USING gin(payload jsonb_path_ops);

CREATE TABLE catalog.rockdev_access_features (
  entity_id uuid PRIMARY KEY REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  feature_kind text NOT NULL CHECK (feature_kind IN ('PARKING','SECTOR_MARKER','APPROACH')),
  canonical_name text NOT NULL CHECK (length(btrim(canonical_name)) BETWEEN 1 AND 240),
  geometry geometry(Geometry,4326) NOT NULL CHECK (
    ST_IsValid(geometry) AND NOT ST_IsEmpty(geometry) AND ST_NDims(geometry)=2
    AND GeometryType(geometry) IN ('POINT','LINESTRING') AND ST_NPoints(geometry) BETWEEN 1 AND 4096
    AND ST_XMin(Box2D(geometry)) >= -180 AND ST_XMax(Box2D(geometry)) <= 180
    AND ST_YMin(Box2D(geometry)) >= -90 AND ST_YMax(Box2D(geometry)) <= 90
  ),
  notes text CHECK (notes IS NULL OR length(notes) <= 10000),
  capacity bigint CHECK (capacity BETWEEN 1 AND 9007199254740991),
  provenance jsonb NOT NULL CHECK (jsonb_typeof(provenance)='object'
    AND provenance->>'source' IN ('MANUAL','GPS','GPX','OSM')
    AND octet_length(convert_to(provenance::text,'UTF8')) <= 65536),
  place_entity_id uuid REFERENCES catalog.places(entity_id) ON DELETE RESTRICT,
  parking_entity_id uuid REFERENCES catalog.rockdev_access_features(entity_id) ON DELETE RESTRICT,
  destination_entity_id uuid REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  direction text CHECK (direction IN ('BOTH','PARKING_TO_PLACE','PLACE_TO_PARKING')),
  distance_metres double precision CHECK (distance_metres > 0 AND distance_metres <= 1000000),
  estimated_minutes integer CHECK (estimated_minutes BETWEEN 1 AND 1440),
  published_change jsonb NOT NULL CHECK (jsonb_typeof(published_change)='object'
    AND published_change->>'entityKind'='ACCESS_FEATURE'),
  CHECK (CASE feature_kind
    WHEN 'PARKING' THEN GeometryType(geometry)='POINT' AND place_entity_id IS NULL
      AND parking_entity_id IS NULL AND destination_entity_id IS NULL AND direction IS NULL
      AND distance_metres IS NULL AND estimated_minutes IS NULL
    WHEN 'SECTOR_MARKER' THEN GeometryType(geometry)='POINT' AND place_entity_id IS NOT NULL
      AND parking_entity_id IS NULL AND destination_entity_id IS NULL AND direction IS NULL
      AND distance_metres IS NULL AND capacity IS NULL AND estimated_minutes IS NULL
    WHEN 'APPROACH' THEN GeometryType(geometry)='LINESTRING' AND place_entity_id IS NULL
      AND parking_entity_id IS NOT NULL AND destination_entity_id IS NOT NULL AND direction IS NOT NULL
      AND distance_metres IS NOT NULL AND capacity IS NULL
    ELSE false END)
);
CREATE INDEX catalog_rockdev_access_geometry_idx ON catalog.rockdev_access_features USING gist(geometry);
CREATE INDEX catalog_rockdev_access_place_idx ON catalog.rockdev_access_features(place_entity_id);
CREATE INDEX catalog_rockdev_access_parking_idx ON catalog.rockdev_access_features(parking_entity_id);
CREATE INDEX catalog_rockdev_access_destination_idx ON catalog.rockdev_access_features(destination_entity_id);

CREATE TABLE catalog.rockdev_parking_served_places (
  parking_entity_id uuid NOT NULL REFERENCES catalog.rockdev_access_features(entity_id) ON DELETE RESTRICT,
  place_entity_id uuid NOT NULL REFERENCES catalog.places(entity_id) ON DELETE RESTRICT,
  sort_order integer NOT NULL CHECK (sort_order BETWEEN 0 AND 99),
  PRIMARY KEY(parking_entity_id,place_entity_id),
  UNIQUE(parking_entity_id,sort_order)
);
CREATE INDEX catalog_rockdev_parking_served_place_idx
  ON catalog.rockdev_parking_served_places(place_entity_id,parking_entity_id);

CREATE OR REPLACE FUNCTION catalog.validate_typed_entity_kind()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expected_kind text; actual_kind text;
BEGIN
  expected_kind := CASE TG_TABLE_NAME WHEN 'places' THEN 'PLACE' WHEN 'problems' THEN 'PROBLEM'
    WHEN 'topos' THEN 'TOPO' WHEN 'source_topos' THEN 'TOPO' WHEN 'routes' THEN 'ROUTE' WHEN 'pitches' THEN 'PITCH'
    WHEN 'access_features' THEN 'ACCESS_FEATURE' WHEN 'rockdev_access_features' THEN 'ACCESS_FEATURE'
    WHEN 'access_maps' THEN 'ACCESS_MAP' WHEN 'place_context' THEN 'PLACE_CONTEXT' END;
  SELECT kind::text INTO actual_kind FROM catalog.entities WHERE id=NEW.entity_id;
  IF actual_kind IS DISTINCT FROM expected_kind OR expected_kind IS NULL THEN
    RAISE EXCEPTION 'catalog typed row does not match entity kind'
      USING ERRCODE='23514', CONSTRAINT='catalog_typed_entity_kind';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION catalog.assert_entity_shape(target_entity_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE expected_kind text; actual_kinds text[];
BEGIN
  SELECT kind::text INTO expected_kind FROM catalog.entities WHERE id=target_entity_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT array_agg(shape.kind) INTO actual_kinds FROM (
    SELECT 'PLACE' AS kind FROM catalog.places WHERE entity_id=target_entity_id
    UNION ALL SELECT 'PROBLEM' FROM catalog.problems WHERE entity_id=target_entity_id
    UNION ALL SELECT 'TOPO' FROM catalog.topos WHERE entity_id=target_entity_id
    UNION ALL SELECT 'TOPO' FROM catalog.source_topos WHERE entity_id=target_entity_id
    UNION ALL SELECT 'ROUTE' FROM catalog.routes WHERE entity_id=target_entity_id
    UNION ALL SELECT 'PITCH' FROM catalog.pitches WHERE entity_id=target_entity_id
    UNION ALL SELECT 'ACCESS_FEATURE' FROM catalog.access_features WHERE entity_id=target_entity_id
    UNION ALL SELECT 'ACCESS_FEATURE' FROM catalog.rockdev_access_features WHERE entity_id=target_entity_id
    UNION ALL SELECT 'ACCESS_MAP' FROM catalog.access_maps WHERE entity_id=target_entity_id
    UNION ALL SELECT 'PLACE_CONTEXT' FROM catalog.place_context WHERE entity_id=target_entity_id
  ) shape;
  IF actual_kinds IS DISTINCT FROM ARRAY[expected_kind] THEN
    RAISE EXCEPTION 'catalog entity requires exactly one matching typed row'
      USING ERRCODE='23514', CONSTRAINT='catalog_entity_typed_shape_required';
  END IF;
END;
$$;

CREATE TRIGGER catalog_rockdev_access_entity_kind BEFORE INSERT OR UPDATE OF entity_id
  ON catalog.rockdev_access_features FOR EACH ROW EXECUTE FUNCTION catalog.validate_typed_entity_kind();
CREATE TRIGGER catalog_rockdev_access_id_immutable BEFORE UPDATE OF entity_id
  ON catalog.rockdev_access_features FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE CONSTRAINT TRIGGER catalog_rockdev_access_shape_required AFTER INSERT OR UPDATE OR DELETE
  ON catalog.rockdev_access_features DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION catalog.validate_entity_shape_after_typed_change();

REVOKE ALL ON catalog.entity_characteristics,catalog.rockdev_access_features,
  catalog.rockdev_parking_served_places FROM PUBLIC;
GRANT SELECT ON catalog.entity_characteristics,catalog.rockdev_access_features,
  catalog.rockdev_parking_served_places TO rockdb_api_read;
GRANT SELECT,INSERT,UPDATE,DELETE ON catalog.entity_characteristics,
  catalog.rockdev_parking_served_places TO rockdb_api_write;
GRANT SELECT,INSERT,UPDATE ON catalog.rockdev_access_features TO rockdb_api_write;
