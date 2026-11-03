-- Rockdev works out which region an imported area sits in, and which areas from
-- separate files of one guide are the same place. The source facts state neither.
CREATE TABLE catalog.source_area_places(
  source_id uuid NOT NULL,
  source_subject_id text NOT NULL,
  rockdev_source_id uuid NOT NULL,
  region_id uuid,
  region_name text CHECK(region_name IS NULL OR char_length(region_name) BETWEEN 1 AND 240),
  region_geometry geometry(Geometry,4326),
  region_extent geometry(Geometry,4326),
  same_as_source_id uuid,
  same_as_subject_id text,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(source_id,source_subject_id),
  CHECK((region_id IS NULL)=(region_name IS NULL)),
  CHECK((same_as_source_id IS NULL)=(same_as_subject_id IS NULL))
);
GRANT SELECT ON catalog.source_area_places TO rockdb_api_read,rockdb_api_write;
GRANT INSERT,UPDATE,DELETE ON catalog.source_area_places TO rockdb_api_write;
