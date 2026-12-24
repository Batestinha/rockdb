-- Keep original authorization inputs and all previous renderings. A revised
-- spread replaces only its own earlier edition in the display projection.
ALTER TABLE catalog.guide_visuals RENAME TO guide_visual_versions;

CREATE TABLE catalog.guide_visual_supersessions (
  previous_asset_id uuid PRIMARY KEY REFERENCES catalog.guide_visual_versions(asset_id),
  replacement_asset_id uuid NOT NULL UNIQUE REFERENCES catalog.guide_visual_versions(asset_id),
  receipt_sha256 text NOT NULL CHECK (receipt_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (previous_asset_id <> replacement_asset_id)
);
REVOKE ALL ON catalog.guide_visual_supersessions FROM PUBLIC;
CREATE FUNCTION catalog.check_guide_visual_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM catalog.guide_visual_versions p, catalog.guide_visual_versions n
    WHERE p.asset_id=NEW.previous_asset_id AND n.asset_id=NEW.replacement_asset_id
      AND p.place_id=n.place_id AND p.originals=n.originals
      AND p.info->>'kind'='spread' AND n.info->>'kind'='spread'
      AND p.info->'maps'=n.info->'maps' AND p.info->'pages'=n.info->'pages'
      AND n.receipt_sha256=NEW.receipt_sha256 AND p.created_at<n.created_at
  ) THEN
    RAISE EXCEPTION 'A revised spread must preserve the place, sources, maps and pages';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guide_visual_revision_check BEFORE INSERT ON catalog.guide_visual_supersessions
  FOR EACH ROW EXECUTE FUNCTION catalog.check_guide_visual_revision();
CREATE TRIGGER guide_visual_revision_immutable BEFORE UPDATE OR DELETE ON catalog.guide_visual_supersessions
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER guide_visual_revision_no_truncate BEFORE TRUNCATE ON catalog.guide_visual_supersessions
  FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();

-- One base relation keeps this insertable for the restricted crop receiver.
CREATE VIEW catalog.guide_visuals AS
  SELECT v.* FROM catalog.guide_visual_versions v
  WHERE NOT EXISTS (SELECT FROM catalog.guide_visual_supersessions s
                    WHERE s.previous_asset_id=v.asset_id);
REVOKE ALL ON catalog.guide_visuals FROM PUBLIC;
REVOKE SELECT ON catalog.guide_visual_versions FROM rockdb_api_read,rockdb_api_write;
GRANT SELECT ON catalog.guide_visuals TO rockdb_api_read,rockdb_api_write;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='rockdb_guide_cache') THEN
    REVOKE SELECT,INSERT ON catalog.guide_visual_versions FROM rockdb_guide_cache;
    GRANT SELECT,INSERT ON catalog.guide_visuals TO rockdb_guide_cache;
  END IF;
END $$;
