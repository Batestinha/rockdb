-- Read-only display assets. No record, grade, hierarchy or publication authority.
CREATE TABLE catalog.guide_figure_batches (
  run_sha256 text NOT NULL CHECK (run_sha256 ~ '^[0-9a-f]{64}$'),
  job_sha256 text NOT NULL CHECK (job_sha256 ~ '^[0-9a-f]{64}$'),
  receipt_sha256 text UNIQUE NOT NULL CHECK (receipt_sha256 ~ '^[0-9a-f]{64}$'),
  readings text[] NOT NULL CHECK (cardinality(readings)=2),
  figure_count integer NOT NULL CHECK (figure_count BETWEEN 0 AND 512),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (run_sha256,job_sha256)
);
CREATE TABLE catalog.guide_figure_cache (
  receipt_sha256 text REFERENCES catalog.guide_figure_batches(receipt_sha256),
  proof_sha256 text CHECK (proof_sha256 ~ '^[0-9a-f]{64}$'),
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  page_number integer NOT NULL CHECK (page_number>=0),
  image_sha256 text NOT NULL CHECK (image_sha256 ~ '^[0-9a-f]{64}$'),
  kind text NOT NULL CHECK (kind IN ('map','photo','topo','drawing')),
  box integer[] NOT NULL CHECK (cardinality(box)=4 AND array_position(box,NULL) IS NULL
    AND box[1]>=0 AND box[2]>=0 AND box[3]<=1000 AND box[4]<=1000 AND box[1]<box[3] AND box[2]<box[4]),
  asset_id uuid NOT NULL REFERENCES catalog.climb_assets(asset_id),
  PRIMARY KEY(receipt_sha256,proof_sha256)
);
CREATE INDEX guide_figure_page ON catalog.guide_figure_cache(source_sha256,page_number);
REVOKE ALL ON catalog.guide_figure_batches,catalog.guide_figure_cache FROM PUBLIC;
CREATE TRIGGER guide_figure_batches_immutable BEFORE UPDATE OR DELETE ON catalog.guide_figure_batches
 FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER guide_figure_batches_no_truncate BEFORE TRUNCATE ON catalog.guide_figure_batches
 FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER guide_figure_cache_immutable BEFORE UPDATE OR DELETE ON catalog.guide_figure_cache
 FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER guide_figure_cache_no_truncate BEFORE TRUNCATE ON catalog.guide_figure_cache
 FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
