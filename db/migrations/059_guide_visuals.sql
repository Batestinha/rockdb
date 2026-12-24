-- Immutable display crops and spreads. Every original must still be readable.
CREATE TABLE catalog.guide_visuals (
  asset_id uuid PRIMARY KEY REFERENCES catalog.climb_assets(asset_id),
  place_id text NOT NULL CHECK(length(place_id) BETWEEN 1 AND 240),
  originals text[] NOT NULL CHECK(cardinality(originals) BETWEEN 1 AND 32
    AND array_position(originals,NULL) IS NULL
    AND array_to_string(originals,',') ~ '^[0-9a-f]{64}(,[0-9a-f]{64})*$'),
  info jsonb NOT NULL CHECK (jsonb_typeof(info)='object' AND info ? 'kind'
    AND info->>'kind' IN ('panel','spread') AND octet_length(info::text)<65536),
  receipt_sha256 text NOT NULL CHECK (receipt_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX guide_visuals_place ON catalog.guide_visuals(place_id);
CREATE INDEX climb_assets_by_hash ON catalog.climb_assets(sha256);
REVOKE ALL ON catalog.guide_visuals FROM PUBLIC;
GRANT SELECT ON catalog.guide_visuals TO rockdb_api_read,rockdb_api_write;
CREATE TRIGGER guide_visuals_immutable BEFORE UPDATE OR DELETE ON catalog.guide_visuals
 FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER guide_visuals_no_truncate BEFORE TRUNCATE ON catalog.guide_visuals
 FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
