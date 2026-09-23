-- Runtime SQL uses unaccent/pg_trgm/PostGIS/pgcrypto installed in public.
-- Schema visibility is separate from function EXECUTE and catalog table rights.
-- Do not grant CREATE, restore PUBLIC access, or change the applied migrations.
GRANT USAGE ON SCHEMA public
TO rockdb_api_read, rockdb_api_write, rockdb_reconciliation;
