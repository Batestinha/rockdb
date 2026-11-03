-- Clean guidebook photos with their vector problem lines, passed on to Rockdev.
CREATE TABLE catalog.source_topo_deliveries(
  sequence bigserial PRIMARY KEY,
  source_id uuid NOT NULL,
  source_document_id uuid NOT NULL,
  image_sha256 text NOT NULL CHECK(image_sha256 ~ '^[a-f0-9]{64}$'),
  mime_type text NOT NULL CHECK(mime_type='image/jpeg'),
  width integer NOT NULL CHECK(width BETWEEN 1 AND 20000),
  height integer NOT NULL CHECK(height BETWEEN 1 AND 20000),
  page integer NOT NULL CHECK(page>=1),
  citation text NOT NULL CHECK(char_length(citation) BETWEEN 1 AND 2000),
  lines jsonb NOT NULL CHECK(jsonb_typeof(lines)='array'),
  image_bytes bytea NOT NULL CHECK(octet_length(image_bytes)<=33554432),
  request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(source_document_id,image_sha256),
  CHECK(encode(public.digest(image_bytes,'sha256'),'hex')=image_sha256)
);
CREATE TRIGGER source_topo_deliveries_immutable BEFORE UPDATE OR DELETE ON catalog.source_topo_deliveries
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
GRANT SELECT ON catalog.source_topo_deliveries TO rockdb_api_read,rockdb_api_write;
GRANT INSERT ON catalog.source_topo_deliveries TO rockdb_api_write;
GRANT USAGE,SELECT ON SEQUENCE catalog.source_topo_deliveries_sequence_seq TO rockdb_api_write;
