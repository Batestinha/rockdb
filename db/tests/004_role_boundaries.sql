\set ON_ERROR_STOP on

DO $$
DECLARE relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY['catalog.routes','catalog.pitches'] LOOP
    IF NOT has_table_privilege('rockdb_api_read',relation_name,'SELECT')
      OR has_table_privilege('rockdb_api_read',relation_name,'INSERT,UPDATE,DELETE,TRUNCATE')
      OR NOT has_table_privilege('rockdb_api_write',relation_name,'SELECT')
      OR NOT has_table_privilege('rockdb_api_write',relation_name,'INSERT')
      OR NOT has_table_privilege('rockdb_api_write',relation_name,'UPDATE')
      OR has_table_privilege('rockdb_api_write',relation_name,'DELETE,TRUNCATE')
      OR has_table_privilege('rockdb_reconciliation',relation_name,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') THEN
      RAISE EXCEPTION 'route/pitch role boundary is invalid for %',relation_name;
    END IF;
  END LOOP;
  IF NOT has_table_privilege('rockdb_api_read', 'catalog.entities', 'SELECT')
     OR NOT has_table_privilege('rockdb_api_read', 'catalog.places', 'SELECT')
     OR NOT has_table_privilege('rockdb_api_read', 'catalog.problems', 'SELECT')
     OR NOT has_table_privilege('rockdb_api_read', 'catalog.topos', 'SELECT')
     OR NOT has_table_privilege('rockdb_api_read', 'catalog.topo_lines', 'SELECT')
     OR NOT has_table_privilege('rockdb_api_read', 'catalog.entity_versions', 'SELECT')
     OR NOT has_table_privilege('rockdb_api_read', 'catalog.media_assets', 'SELECT')
     OR has_table_privilege('rockdb_api_read', 'catalog.entities', 'INSERT') THEN
    RAISE EXCEPTION 'RockDB read role is not read-only';
  END IF;
  IF NOT has_table_privilege('rockdb_api_write', 'catalog.publication_proposals', 'SELECT')
     OR NOT has_table_privilege('rockdb_api_write', 'catalog.publication_proposals', 'INSERT')
     OR NOT has_table_privilege('rockdb_api_write', 'catalog.publication_proposals', 'UPDATE')
     OR has_table_privilege('rockdb_api_write', 'catalog.publication_proposals', 'TRUNCATE') THEN
    RAISE EXCEPTION 'RockDB write role privileges are invalid';
  END IF;
  IF has_table_privilege('rockdb_reconciliation', 'audit.events', 'INSERT')
     OR NOT has_function_privilege(
       'rockdb_reconciliation', 'catalog.record_media_reconciliation_plan(jsonb)', 'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'RockDB reconciliation role bypasses its ledger functions';
  END IF;
  IF has_schema_privilege('rockdb_api_write', 'catalog', 'CREATE')
     OR has_schema_privilege('rockdb_reconciliation', 'catalog', 'CREATE') THEN
    RAISE EXCEPTION 'RockDB runtime role has schema creation privilege';
  END IF;
  IF has_table_privilege('rockdb_api_write','catalog.source_references','UPDATE,DELETE,TRUNCATE') THEN
    RAISE EXCEPTION 'publication role can mutate retained source bindings';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_auth_members AS membership
    JOIN pg_roles AS role_row ON role_row.oid = membership.member
    WHERE role_row.rolname IN ('rockdb_api_read', 'rockdb_api_write', 'rockdb_reconciliation')
  ) THEN
    RAISE EXCEPTION 'RockDB group role inherits an unreviewed role';
  END IF;
END;
$$;

BEGIN;
SET LOCAL ROLE rockdb_api_read;
DO $$
BEGIN
  BEGIN
    INSERT INTO catalog.publication_proposals (
      source_system, source_record_id, source_version, idempotency_key,
      schema_version, submitted_by, submitted_authorization_decision_id,
      payload, payload_sha256
    ) VALUES (
      'CLIMBING_INGEST', 'forbidden-read-role', 'v1', 'forbidden-read-role',
      1, '10000000-0000-4000-8000-000000000002',
      '10000000-0000-4000-8000-000000000001', '{}',
      '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a'
    );
    RAISE EXCEPTION 'read role unexpectedly inserted a proposal';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;
ROLLBACK;
