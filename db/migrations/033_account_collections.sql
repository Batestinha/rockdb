-- Personal selections are RockDB data, never identity or grant authority.
CREATE TABLE catalog.collections (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL, definition jsonb NOT NULL,
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 deleted_at timestamptz
);
CREATE INDEX collections_owner ON catalog.collections(owner_id,updated_at DESC) WHERE deleted_at IS NULL;
CREATE TABLE catalog.collection_editions (
 id uuid PRIMARY KEY, collection_id uuid NOT NULL REFERENCES catalog.collections(id), owner_id uuid NOT NULL,
 definition jsonb NOT NULL, visibilities text[] NOT NULL,
 state text NOT NULL CHECK(state IN('QUEUED','BUILDING','READY','FAILED','CANCELLED')),
 manifest jsonb, error text, progress integer NOT NULL DEFAULT 0 CHECK(progress BETWEEN 0 AND 100),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), completed_at timestamptz,
 deleted_at timestamptz, quarantine_after timestamptz,
 CHECK ((deleted_at IS NULL)=(quarantine_after IS NULL))
);
CREATE INDEX collection_editions_owner ON catalog.collection_editions(owner_id,collection_id,created_at DESC);
CREATE TABLE catalog.collection_chunks (
 edition_id uuid NOT NULL REFERENCES catalog.collection_editions(id), ordinal integer NOT NULL CHECK(ordinal>=0),
 sha256 text NOT NULL CHECK(sha256~'^[a-f0-9]{64}$'), bytes bytea NOT NULL CHECK(octet_length(bytes)<=4194304),
 item_count integer NOT NULL CHECK(item_count>0), PRIMARY KEY(edition_id,ordinal)
);
CREATE TABLE catalog.collection_assets (
 edition_id uuid NOT NULL REFERENCES catalog.collection_editions(id), sha256 text NOT NULL CHECK(sha256~'^[a-f0-9]{64}$'),
 byte_size bigint NOT NULL CHECK(byte_size>0 AND byte_size<=67108864), mime_type text NOT NULL,
 PRIMARY KEY(edition_id,sha256)
);
CREATE TABLE catalog.guidebook_jobs (
 id uuid PRIMARY KEY, edition_id uuid NOT NULL REFERENCES catalog.collection_editions(id), owner_id uuid NOT NULL,
 format text NOT NULL CHECK(format IN('A4','A5','BOTH')), language text NOT NULL CHECK(language IN('en','pt')),
 state text NOT NULL CHECK(state IN('QUEUED','BUILDING','READY','FAILED','CANCELLED')), progress integer NOT NULL DEFAULT 0 CHECK(progress BETWEEN 0 AND 100),
 error text, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), completed_at timestamptz, deleted_at timestamptz, quarantine_after timestamptz,
 CHECK ((deleted_at IS NULL)=(quarantine_after IS NULL))
);
CREATE TABLE catalog.guidebook_files (
 job_id uuid NOT NULL REFERENCES catalog.guidebook_jobs(id), format text NOT NULL CHECK(format IN('A4','A5')),
 sha256 text NOT NULL CHECK(sha256~'^[a-f0-9]{64}$'), bytes bytea NOT NULL CHECK(octet_length(bytes)<=67108864),
 PRIMARY KEY(job_id,format)
);
-- Frozen contents can only be appended. Deletion is a separate, audited retention operation.
CREATE TRIGGER collection_chunks_immutable BEFORE UPDATE OR DELETE ON catalog.collection_chunks FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER collection_assets_immutable BEFORE UPDATE OR DELETE ON catalog.collection_assets FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER guidebook_files_immutable BEFORE UPDATE OR DELETE ON catalog.guidebook_files FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
GRANT SELECT,INSERT,UPDATE ON catalog.collections,catalog.collection_editions,catalog.guidebook_jobs TO rockdb_api_write;
GRANT SELECT,INSERT ON catalog.collection_chunks,catalog.collection_assets,catalog.guidebook_files TO rockdb_api_write;
GRANT SELECT ON catalog.collections,catalog.collection_editions,catalog.collection_chunks,catalog.collection_assets,catalog.guidebook_jobs,catalog.guidebook_files TO rockdb_api_read,rockdb_reconciliation;
