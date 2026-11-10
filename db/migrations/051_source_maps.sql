-- The original guide maps of an area or sector, shown on its Overview (user, 2026-11-10).
-- Rockingest delivers one place's complete set at a time (rockingest.source-map.v1, 0..3 maps).
-- RockDB keeps every delivery unchanged and offers the newest set of each place to the climbing
-- owner as its CATALOG media provider. The owner decides where and to whom they are shown.

-- Every image once, by digest. An area and its sector printed on the same page share one row.
CREATE TABLE catalog.source_map_images(
  sha256 text PRIMARY KEY CHECK(sha256 ~ '^[a-f0-9]{64}$'),
  mime_type text NOT NULL CHECK(mime_type='image/jpeg'),
  width integer NOT NULL CHECK(width BETWEEN 1 AND 20000),
  height integer NOT NULL CHECK(height BETWEEN 1 AND 20000),
  bytes bytea NOT NULL CHECK(octet_length(bytes) BETWEEN 1 AND 33554432),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(encode(public.digest(bytes,'sha256'),'hex')=sha256)
);
CREATE TRIGGER source_map_images_immutable BEFORE UPDATE OR DELETE ON catalog.source_map_images
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();

-- One place's complete set of maps, as declared, without the image bytes. `maps` keeps each map's
-- page, citation, crop and the digests, sizes and media identities of its full page and crop.
CREATE TABLE catalog.source_map_deliveries(
  sequence bigserial PRIMARY KEY,
  source_id uuid NOT NULL,
  source_document_id uuid NOT NULL,
  source_subject_id text NOT NULL CHECK(source_subject_id ~ '^[^[:space:][:cntrl:]]{1,200}$'),
  subject_kind text NOT NULL CHECK(subject_kind IN('AREA','SECTOR')),
  revision integer NOT NULL CHECK(revision>=1),
  maps jsonb NOT NULL CHECK(jsonb_typeof(maps)='array' AND jsonb_array_length(maps)<=3),
  request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(source_document_id,source_subject_id,revision)
);
CREATE INDEX source_map_deliveries_place ON catalog.source_map_deliveries(source_id,source_subject_id,sequence DESC);
CREATE TRIGGER source_map_deliveries_immutable BEFORE UPDATE OR DELETE ON catalog.source_map_deliveries
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();

-- What the owner has been offered: per place (its source alias, `sourceId:subjectId`), the delivery
-- now shown and a revision from one rising counter. A place joins once the owner knows it, so a
-- delivery that arrives before its place waits here instead of being skipped.
CREATE SEQUENCE catalog.source_map_media_revision;
CREATE TABLE catalog.source_map_media_places(
  place_key text PRIMARY KEY CHECK(char_length(place_key) BETWEEN 1 AND 512 AND place_key !~ '[[:space:][:cntrl:]]'),
  delivery_sequence bigint NOT NULL REFERENCES catalog.source_map_deliveries(sequence),
  revision bigint NOT NULL UNIQUE CHECK(revision>=1)
);

GRANT SELECT ON catalog.source_map_images,catalog.source_map_deliveries,catalog.source_map_media_places TO rockdb_api_read,rockdb_api_write;
GRANT INSERT ON catalog.source_map_images,catalog.source_map_deliveries TO rockdb_api_write;
GRANT INSERT,UPDATE ON catalog.source_map_media_places TO rockdb_api_write;
GRANT USAGE,SELECT ON SEQUENCE catalog.source_map_deliveries_sequence_seq,catalog.source_map_media_revision TO rockdb_api_write;
