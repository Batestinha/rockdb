DO $$
DECLARE target_role text; role_row pg_roles%ROWTYPE;
BEGIN
  FOREACH target_role IN ARRAY ARRAY[
    'rockdb_api_read', 'rockdb_api_write', 'rockdb_reconciliation'
  ] LOOP
    SELECT * INTO role_row FROM pg_roles WHERE rolname = target_role;
    IF role_row.rolname IS NULL THEN
      RAISE EXCEPTION 'database administrator must pre-provision NOLOGIN role %', target_role;
    END IF;
    IF role_row.rolcanlogin OR role_row.rolsuper OR role_row.rolcreatedb
       OR role_row.rolcreaterole OR role_row.rolreplication OR role_row.rolbypassrls THEN
      RAISE EXCEPTION 'pre-provisioned RockDB group role % has unsafe attributes', target_role;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_auth_members WHERE member = role_row.oid) THEN
      RAISE EXCEPTION 'pre-provisioned RockDB group role % inherits another role', target_role;
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON SCHEMA rockdb, audit, catalog FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA rockdb, audit, catalog FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA rockdb, audit, catalog FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA rockdb, audit, catalog FROM PUBLIC;
REVOKE ALL ON SCHEMA rockdb, audit, catalog
FROM rockdb_api_read, rockdb_api_write, rockdb_reconciliation;
REVOKE ALL ON ALL TABLES IN SCHEMA rockdb, audit, catalog
FROM rockdb_api_read, rockdb_api_write, rockdb_reconciliation;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA rockdb, audit, catalog
FROM rockdb_api_read, rockdb_api_write, rockdb_reconciliation;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA rockdb, audit, catalog
FROM rockdb_api_read, rockdb_api_write, rockdb_reconciliation;

GRANT USAGE ON SCHEMA catalog TO rockdb_api_read, rockdb_api_write, rockdb_reconciliation;
GRANT USAGE ON SCHEMA audit TO rockdb_api_write, rockdb_reconciliation;

GRANT SELECT ON
  catalog.entities,
  catalog.places,
  catalog.problems,
  catalog.topos,
  catalog.topo_lines,
  catalog.entity_versions,
  catalog.media_assets
TO rockdb_api_read;

GRANT SELECT, INSERT ON catalog.actor_snapshots TO rockdb_api_write;
GRANT SELECT, INSERT, UPDATE ON catalog.publication_proposals TO rockdb_api_write;
GRANT SELECT, INSERT ON catalog.proposal_decisions TO rockdb_api_write;
GRANT SELECT, INSERT, UPDATE ON catalog.entities TO rockdb_api_write;
GRANT SELECT, INSERT, UPDATE ON catalog.places TO rockdb_api_write;
GRANT SELECT, INSERT, UPDATE ON catalog.problems TO rockdb_api_write;
GRANT SELECT, INSERT, UPDATE ON catalog.topos TO rockdb_api_write;
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.topo_lines TO rockdb_api_write;
GRANT SELECT, INSERT ON catalog.entity_versions TO rockdb_api_write;
GRANT SELECT, INSERT ON catalog.source_references TO rockdb_api_write;
GRANT SELECT, INSERT ON catalog.source_observations TO rockdb_api_write;
GRANT SELECT, INSERT ON catalog.proposal_entity_links TO rockdb_api_write;
GRANT SELECT, INSERT ON catalog.publication_receipts TO rockdb_api_write;
GRANT SELECT, INSERT, UPDATE ON catalog.outbox TO rockdb_api_write;
GRANT SELECT, INSERT ON catalog.media_assets TO rockdb_api_write;
GRANT SELECT, INSERT ON catalog.media_import_receipts TO rockdb_api_write;
GRANT SELECT, INSERT ON catalog.topo_media_checkpoints TO rockdb_api_write;
GRANT SELECT, INSERT ON catalog.topo_line_evidence TO rockdb_api_write;
GRANT SELECT, INSERT ON catalog.media_import_asset_verifications TO rockdb_api_write;
GRANT INSERT ON audit.events TO rockdb_api_write;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA catalog, audit TO rockdb_api_write;
GRANT EXECUTE ON FUNCTION catalog.canonical_json(jsonb) TO rockdb_api_write;
GRANT EXECUTE ON FUNCTION catalog.canonical_json_sha256(jsonb) TO rockdb_api_write;
GRANT EXECUTE ON FUNCTION catalog.length_prefixed_utf8(text) TO rockdb_api_write;
GRANT EXECUTE ON FUNCTION catalog.topo_line_evidence_sha256(uuid) TO rockdb_api_write;

GRANT SELECT ON
  catalog.media_assets,
  catalog.media_import_receipts,
  catalog.topo_media_checkpoints,
  catalog.media_import_asset_verifications,
  catalog.media_reconciliation_runs,
  catalog.media_quarantine_events
TO rockdb_reconciliation;
GRANT EXECUTE ON FUNCTION catalog.record_media_reconciliation_plan(jsonb)
TO rockdb_reconciliation;
GRANT EXECUTE ON FUNCTION catalog.record_media_quarantine_event(
  uuid, text, catalog.media_quarantine_event_kind, jsonb
) TO rockdb_reconciliation;

ALTER DEFAULT PRIVILEGES IN SCHEMA catalog REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA catalog REVOKE ALL ON SEQUENCES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA catalog REVOKE ALL ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA audit REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA audit REVOKE ALL ON SEQUENCES FROM PUBLIC;
