-- Rockingest verifies the displayed region and redundant image digests.
-- Map identities, raw images and owner records are preserved.
CREATE TABLE catalog.guide_map_views (
  place_id text NOT NULL CHECK (length(place_id) BETWEEN 1 AND 240),
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  covered text[] NOT NULL DEFAULT '{}' CHECK (
    cardinality(covered) <= 64 AND array_position(covered,NULL) IS NULL
    AND (cardinality(covered)=0 OR array_to_string(covered,',') ~ '^[0-9a-f]{64}(,[0-9a-f]{64})*$')
    AND NOT (source_sha256=ANY(covered))),
  asset_id uuid REFERENCES catalog.climb_assets(asset_id),
  crop jsonb,
  receipt_sha256 text NOT NULL CHECK (receipt_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (place_id, source_sha256),
  CHECK ((asset_id IS NULL AND crop IS NULL AND cardinality(covered)>0)
    OR (asset_id IS NOT NULL AND crop IS NOT NULL AND jsonb_typeof(crop)='array'
        AND jsonb_array_length(crop)=4 AND octet_length(crop::text)<200))
);
CREATE INDEX guide_map_view_asset ON catalog.guide_map_views(asset_id) WHERE asset_id IS NOT NULL;
REVOKE ALL ON catalog.guide_map_views FROM PUBLIC;
GRANT SELECT ON catalog.guide_map_views TO rockdb_api_read,rockdb_api_write;
CREATE TRIGGER guide_map_views_immutable BEFORE UPDATE OR DELETE ON catalog.guide_map_views
 FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER guide_map_views_no_truncate BEFORE TRUNCATE ON catalog.guide_map_views
 FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
