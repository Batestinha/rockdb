-- Automatic working-place projection is independent of historical approval contracts.
CREATE TABLE catalog.rockdev_projection_snapshots (
  snapshot_id uuid PRIMARY KEY,source_id uuid NOT NULL,revision bigint NOT NULL CHECK(revision>0),
  sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),previous_sha256 text,
  payload jsonb NOT NULL,receipt jsonb NOT NULL,received_at timestamptz NOT NULL,
  UNIQUE(source_id,revision),UNIQUE(source_id,sha256)
);
CREATE TABLE catalog.rockdev_projection_head (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),source_id uuid NOT NULL,
  snapshot_id uuid NOT NULL REFERENCES catalog.rockdev_projection_snapshots(snapshot_id),
  revision bigint NOT NULL,sha256 text NOT NULL
);
CREATE TABLE catalog.rockdev_explorer_nodes (
  source_id uuid NOT NULL,id uuid NOT NULL,parent_id uuid,kind text NOT NULL,name text NOT NULL,
  root_ids uuid[] NOT NULL,context boolean NOT NULL,body jsonb NOT NULL,
  geometry geometry(Geometry,4326),extent geometry(Geometry,4326),
  snapshot_id uuid NOT NULL REFERENCES catalog.rockdev_projection_snapshots(snapshot_id),
  PRIMARY KEY(source_id,id),CHECK(geometry IS NULL OR (ST_IsValid(geometry) AND NOT ST_IsEmpty(geometry))),
  CHECK(extent IS NULL OR (ST_IsValid(extent) AND NOT ST_IsEmpty(extent)))
);
CREATE INDEX rockdev_explorer_geometry ON catalog.rockdev_explorer_nodes USING gist(geometry);
CREATE INDEX rockdev_explorer_extent ON catalog.rockdev_explorer_nodes USING gist(extent);
CREATE INDEX rockdev_explorer_parents ON catalog.rockdev_explorer_nodes(source_id,parent_id);
CREATE INDEX rockdev_explorer_roots ON catalog.rockdev_explorer_nodes USING gin(root_ids);
CREATE INDEX rockdev_explorer_search ON catalog.rockdev_explorer_nodes USING gin(to_tsvector('simple',name));
CREATE TABLE catalog.explorer_media_copies (
  sha256 text PRIMARY KEY CHECK(sha256 ~ '^[a-f0-9]{64}$'),
  byte_size bigint NOT NULL CHECK(byte_size>0),mime_type text NOT NULL,
  copied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE catalog.explorer_media_copy_attempts (
  sha256 text PRIMARY KEY CHECK(sha256 ~ '^[a-f0-9]{64}$'),attempts integer NOT NULL DEFAULT 1,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '30 seconds'
);
CREATE TRIGGER rockdev_projection_immutable BEFORE UPDATE OR DELETE ON catalog.rockdev_projection_snapshots
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER rockdev_projection_no_truncate BEFORE TRUNCATE ON catalog.rockdev_projection_snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
GRANT SELECT ON catalog.rockdev_projection_snapshots,catalog.rockdev_projection_head,catalog.rockdev_explorer_nodes,catalog.explorer_media_copies TO rockdb_api_read,rockdb_api_write;
GRANT INSERT ON catalog.rockdev_projection_snapshots,catalog.explorer_media_copies TO rockdb_api_write;
GRANT INSERT,UPDATE ON catalog.rockdev_projection_head TO rockdb_api_write;
GRANT INSERT,UPDATE,DELETE ON catalog.rockdev_explorer_nodes TO rockdb_api_write;
GRANT SELECT,INSERT,UPDATE ON catalog.explorer_media_copy_attempts TO rockdb_api_write;
