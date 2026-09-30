-- Access v4 adds shared sector paths. Existing proposals, source receipts and
-- entity versions remain immutable and the access entity keeps its identity.
ALTER TABLE catalog.rockdev_access_features ADD COLUMN shared_schema_version integer
  CHECK(shared_schema_version IS NULL OR shared_schema_version=4);
DO $$ DECLARE item record; BEGIN
  FOR item IN SELECT conname FROM pg_constraint
    WHERE conrelid='catalog.rockdev_access_features'::regclass AND contype='c'
      AND (position('geometry' in pg_get_constraintdef(oid))>0
        OR position('CASE feature_kind' in pg_get_constraintdef(oid))>0)
  LOOP EXECUTE format('ALTER TABLE catalog.rockdev_access_features DROP CONSTRAINT %I',item.conname); END LOOP;
END $$;
ALTER TABLE catalog.rockdev_access_features ADD CONSTRAINT catalog_access_geometry_v4 CHECK(
  ST_IsValid(geometry) AND NOT ST_IsEmpty(geometry) AND ST_NDims(geometry)=2
  AND GeometryType(geometry) IN('POINT','LINESTRING','MULTILINESTRING') AND ST_NPoints(geometry) BETWEEN 1 AND 1000000
  AND ST_XMin(Box2D(geometry))>=-180 AND ST_XMax(Box2D(geometry))<=180
  AND ST_YMin(Box2D(geometry))>=-90 AND ST_YMax(Box2D(geometry))<=90);
ALTER TABLE catalog.rockdev_access_features ADD CONSTRAINT catalog_access_shape_v4 CHECK(
  CASE WHEN shared_schema_version=4 THEN feature_kind='APPROACH' AND GeometryType(geometry)='MULTILINESTRING'
    AND place_entity_id IS NULL AND parking_entity_id IS NOT NULL AND destination_entity_id IS NULL
    AND direction IS NULL AND distance_metres IS NULL AND capacity IS NULL AND estimated_minutes IS NULL
  ELSE CASE feature_kind
    WHEN 'PARKING' THEN GeometryType(geometry)='POINT' AND place_entity_id IS NULL
      AND parking_entity_id IS NULL AND destination_entity_id IS NULL AND direction IS NULL
      AND distance_metres IS NULL AND estimated_minutes IS NULL
    WHEN 'SECTOR_MARKER' THEN GeometryType(geometry)='POINT' AND place_entity_id IS NOT NULL
      AND parking_entity_id IS NULL AND destination_entity_id IS NULL AND direction IS NULL
      AND distance_metres IS NULL AND capacity IS NULL AND estimated_minutes IS NULL
    WHEN 'APPROACH' THEN GeometryType(geometry)='LINESTRING' AND place_entity_id IS NULL
      AND parking_entity_id IS NOT NULL AND destination_entity_id IS NOT NULL AND direction IS NOT NULL
      AND distance_metres IS NOT NULL AND capacity IS NULL
    ELSE false END END);

CREATE TABLE catalog.shared_approaches(
  entity_id uuid PRIMARY KEY REFERENCES catalog.rockdev_access_features(entity_id) ON DELETE RESTRICT,
  source_approach_id uuid NOT NULL UNIQUE,
  identity_revision bigint NOT NULL CHECK(identity_revision>0),
  membership_revision bigint NOT NULL CHECK(membership_revision>0),
  published_change jsonb NOT NULL CHECK(jsonb_typeof(published_change)='object'
    AND published_change->>'featureKind'='APPROACH' AND jsonb_typeof(published_change->'owners')='array')
);
CREATE TABLE catalog.shared_approach_paths(
  approach_entity_id uuid NOT NULL REFERENCES catalog.shared_approaches(entity_id) ON DELETE RESTRICT,
  path_id uuid NOT NULL,
  entry_entity_id uuid NOT NULL REFERENCES catalog.rockdev_access_features(entity_id) ON DELETE RESTRICT,
  geometry_revision bigint NOT NULL CHECK(geometry_revision>0),
  notes_revision bigint NOT NULL CHECK(notes_revision>0),
  characteristics_revision bigint NOT NULL CHECK(characteristics_revision>0),
  geometry geometry(LineString,4326) NOT NULL CHECK(NOT ST_IsEmpty(geometry) AND ST_NPoints(geometry) BETWEEN 2 AND 65536),
  distance_metres double precision NOT NULL CHECK(distance_metres>0 AND distance_metres<=100000),
  path_payload jsonb NOT NULL CHECK(jsonb_typeof(path_payload)='object'),
  retired_at timestamptz,
  PRIMARY KEY(approach_entity_id,path_id)
);
CREATE INDEX catalog_shared_approach_path_geometry_idx ON catalog.shared_approach_paths USING gist(geometry);
CREATE TABLE catalog.sector_shared_approaches(
  approach_entity_id uuid NOT NULL,
  sector_entity_id uuid NOT NULL REFERENCES catalog.places(entity_id) ON DELETE RESTRICT,
  path_id uuid NOT NULL,
  membership_revision bigint NOT NULL CHECK(membership_revision>0),
  preference_tier bigint CHECK(preference_tier>0),
  preference_revision bigint NOT NULL CHECK(preference_revision>0),
  retired_at timestamptz,
  PRIMARY KEY(approach_entity_id,sector_entity_id),
  FOREIGN KEY(approach_entity_id,path_id) REFERENCES catalog.shared_approach_paths(approach_entity_id,path_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX catalog_sector_shared_approaches_active_path_idx
  ON catalog.sector_shared_approaches(approach_entity_id,path_id) WHERE retired_at IS NULL;
CREATE INDEX catalog_sector_shared_approaches_rank_idx
  ON catalog.sector_shared_approaches(sector_entity_id,preference_tier) WHERE retired_at IS NULL;
CREATE TABLE catalog.shared_approach_component_versions(
  approach_entity_id uuid NOT NULL REFERENCES catalog.shared_approaches(entity_id) ON DELETE RESTRICT,
  component_kind text NOT NULL CHECK(component_kind IN('IDENTITY','SEGMENT','GEOMETRY','NOTES','CHARACTERISTICS','MEMBERSHIP','PREFERENCE')),
  component_id uuid NOT NULL,
  revision bigint NOT NULL CHECK(revision>0),
  payload jsonb NOT NULL CHECK(jsonb_typeof(payload) IN('object','array')),
  payload_sha256 text NOT NULL CHECK(payload_sha256=catalog.canonical_json_sha256(payload)),
  proposal_id uuid NOT NULL REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(approach_entity_id,component_kind,component_id,revision)
);
CREATE TRIGGER catalog_shared_approach_component_versions_immutable BEFORE UPDATE OR DELETE
  ON catalog.shared_approach_component_versions FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_shared_approach_component_versions_no_truncate BEFORE TRUNCATE
  ON catalog.shared_approach_component_versions FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
REVOKE ALL ON catalog.shared_approaches,catalog.shared_approach_paths,catalog.sector_shared_approaches,
  catalog.shared_approach_component_versions FROM PUBLIC;
GRANT SELECT ON catalog.shared_approaches,catalog.shared_approach_paths,catalog.sector_shared_approaches,
  catalog.shared_approach_component_versions TO rockdb_api_read;
GRANT SELECT,INSERT,UPDATE ON catalog.shared_approaches,catalog.shared_approach_paths,
  catalog.sector_shared_approaches TO rockdb_api_write;
GRANT SELECT,INSERT ON catalog.shared_approach_component_versions TO rockdb_api_write;
GRANT UPDATE(shared_schema_version) ON catalog.rockdev_access_features TO rockdb_api_write;
