-- Access v5 removes active entry-point dependencies and permits a path to be
-- associated with several Sectors and a Sector with several paths. Historical
-- v4 payloads, entry references, proposal receipts and component versions stay
-- intact and readable.
DO $$ DECLARE item record; BEGIN
  FOR item IN SELECT conname FROM pg_constraint
    WHERE conrelid='catalog.rockdev_access_features'::regclass AND contype='c'
      AND position('shared_schema_version' in pg_get_constraintdef(oid))>0
  LOOP EXECUTE format('ALTER TABLE catalog.rockdev_access_features DROP CONSTRAINT %I',item.conname); END LOOP;
END $$;
ALTER TABLE catalog.rockdev_access_features ADD CONSTRAINT catalog_access_shared_schema_version_v5
  CHECK(shared_schema_version IS NULL OR shared_schema_version IN(4,5));

ALTER TABLE catalog.rockdev_access_features ADD CONSTRAINT catalog_access_shape_v5 CHECK(
  CASE WHEN shared_schema_version IN(4,5) THEN feature_kind='APPROACH' AND GeometryType(geometry)='MULTILINESTRING'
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

ALTER TABLE catalog.shared_approach_paths ALTER COLUMN entry_entity_id DROP NOT NULL;
DROP INDEX catalog.catalog_sector_shared_approaches_active_path_idx;
ALTER TABLE catalog.sector_shared_approaches DROP CONSTRAINT sector_shared_approaches_pkey;
ALTER TABLE catalog.sector_shared_approaches ADD PRIMARY KEY(approach_entity_id,sector_entity_id,path_id);
CREATE INDEX catalog_sector_shared_approaches_active_sector_path_idx
  ON catalog.sector_shared_approaches(sector_entity_id,approach_entity_id,path_id) WHERE retired_at IS NULL;

-- Representation version is part of immutable component identity. In
-- particular, entry-bearing geometry v4 cannot collide with entry-free v5 and
-- a v5 preference is scoped to its Sector/path association.
ALTER TABLE catalog.shared_approach_component_versions ADD COLUMN representation_version integer NOT NULL DEFAULT 4
  CHECK(representation_version IN(4,5));
ALTER TABLE catalog.shared_approach_component_versions DROP CONSTRAINT shared_approach_component_versions_pkey;
ALTER TABLE catalog.shared_approach_component_versions ADD PRIMARY KEY
  (approach_entity_id,component_kind,component_id,representation_version,revision);

DROP INDEX catalog.catalog_shared_approach_parking_idx;
CREATE INDEX catalog_shared_approach_parking_idx ON catalog.rockdev_access_features(parking_entity_id)
  WHERE shared_schema_version IN(4,5);

-- V4 retains exact named-entry endpoints. V5 retains only the exact parking
-- start; the final committed coordinate may be anywhere on the map.
CREATE OR REPLACE FUNCTION catalog.check_shared_approach_endpoints(approach_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE schema_version integer;
BEGIN
  SELECT feature.shared_schema_version INTO schema_version
    FROM catalog.shared_approaches a JOIN catalog.entities e ON e.id=a.entity_id
    JOIN catalog.rockdev_access_features feature ON feature.entity_id=a.entity_id
    WHERE a.entity_id=approach_id AND e.state='PUBLISHED';
  IF schema_version IS NULL THEN RETURN; END IF;
  IF NOT EXISTS(SELECT 1 FROM catalog.sector_shared_approaches WHERE approach_entity_id=approach_id AND retired_at IS NULL)
    OR EXISTS(SELECT 1 FROM catalog.shared_approach_paths path
      WHERE path.approach_entity_id=approach_id AND path.retired_at IS NULL AND NOT EXISTS(
        SELECT 1 FROM catalog.sector_shared_approaches own WHERE own.approach_entity_id=path.approach_entity_id
          AND own.path_id=path.path_id AND own.retired_at IS NULL))
    OR EXISTS(SELECT 1 FROM catalog.sector_shared_approaches own
      JOIN catalog.shared_approach_paths path ON path.approach_entity_id=own.approach_entity_id AND path.path_id=own.path_id
      JOIN catalog.rockdev_access_features a ON a.entity_id=own.approach_entity_id
      JOIN catalog.rockdev_access_features parking ON parking.entity_id=a.parking_entity_id
      JOIN catalog.entities parking_entity ON parking_entity.id=parking.entity_id
      JOIN catalog.places sector ON sector.entity_id=own.sector_entity_id
      JOIN catalog.entities sector_entity ON sector_entity.id=sector.entity_id
      LEFT JOIN catalog.rockdev_access_features entry ON entry.entity_id=path.entry_entity_id
      LEFT JOIN catalog.entities entry_entity ON entry_entity.id=entry.entity_id
      WHERE own.approach_entity_id=approach_id AND own.retired_at IS NULL AND (
        path.retired_at IS NOT NULL OR parking.feature_kind<>'PARKING' OR sector.place_kind<>'SECTOR'
        OR parking_entity.state<>'PUBLISHED' OR sector_entity.state<>'PUBLISHED'
        OR public.ST_X(public.ST_StartPoint(path.geometry)) IS DISTINCT FROM public.ST_X(parking.geometry)
        OR public.ST_Y(public.ST_StartPoint(path.geometry)) IS DISTINCT FROM public.ST_Y(parking.geometry)
        OR (schema_version=5 AND path.entry_entity_id IS NOT NULL)
        OR (schema_version=4 AND (entry.feature_kind IS DISTINCT FROM 'SECTOR_MARKER'
          OR entry.place_entity_id IS DISTINCT FROM own.sector_entity_id OR entry_entity.state IS DISTINCT FROM 'PUBLISHED'
          OR public.ST_X(public.ST_EndPoint(path.geometry)) IS DISTINCT FROM public.ST_X(entry.geometry)
          OR public.ST_Y(public.ST_EndPoint(path.geometry)) IS DISTINCT FROM public.ST_Y(entry.geometry))))) THEN
    RAISE EXCEPTION 'Update every affected shared approach association and endpoint atomically, or retire the approach'
      USING ERRCODE='23514',CONSTRAINT='catalog_shared_approach_endpoint_integrity';
  END IF;
END $$;

GRANT UPDATE(shared_schema_version) ON catalog.rockdev_access_features TO rockdb_api_write;
