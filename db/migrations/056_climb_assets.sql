CREATE TABLE catalog.climb_assets (
 asset_id uuid PRIMARY KEY,sha256 text NOT NULL CHECK(sha256~'^[a-f0-9]{64}$'),mime_type text NOT NULL CHECK(mime_type='image/jpeg'),
 width integer NOT NULL CHECK(width BETWEEN 1 AND 20000),height integer NOT NULL CHECK(height BETWEEN 1 AND 20000),
 bytes bytea NOT NULL CHECK(octet_length(bytes) BETWEEN 1 AND 33554432),created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(sha256=encode(public.digest(bytes,'sha256'),'hex')),CHECK(width::bigint*height<=80000000)
);
GRANT SELECT ON catalog.climb_assets TO rockdb_api_read,rockdb_api_write;
GRANT SELECT,INSERT ON catalog.climb_assets TO rockdb_api_write;
CREATE TRIGGER climb_assets_immutable BEFORE UPDATE OR DELETE ON catalog.climb_assets
 FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER climb_assets_no_truncate BEFORE TRUNCATE ON catalog.climb_assets
 FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
