\set ON_ERROR_STOP on

DO $$
DECLARE target_role text;
BEGIN
  FOREACH target_role IN ARRAY ARRAY[
    'rockdb_api_read', 'rockdb_api_write', 'rockdb_reconciliation'
  ] LOOP
    IF NOT has_schema_privilege(target_role, 'public', 'USAGE')
       OR has_schema_privilege(target_role, 'public', 'CREATE') THEN
      RAISE EXCEPTION 'runtime role % needs extension access without schema creation', target_role;
    END IF;
  END LOOP;
  IF has_table_privilege('rockdb_api_read', 'catalog.entities', 'INSERT')
     OR has_table_privilege('rockdb_api_read', 'catalog.entities', 'UPDATE')
     OR has_table_privilege('rockdb_api_read', 'catalog.entities', 'DELETE') THEN
    RAISE EXCEPTION 'extension schema visibility must not grant catalog writes';
  END IF;
END;
$$;

BEGIN;
SET LOCAL ROLE rockdb_api_read;
SELECT 1 / CASE WHEN unaccent('fácil') = 'facil'
  AND similarity('facil', 'facil') = 1
  AND word_similarity('facil', 'facil') = 1 THEN 1 ELSE 0 END;
ROLLBACK;

BEGIN;
SET LOCAL ROLE rockdb_api_write;
SELECT 1 / CASE WHEN unaccent('fácil') = 'facil'
  AND similarity('facil', 'facil') = 1 THEN 1 ELSE 0 END;
ROLLBACK;

BEGIN;
SET LOCAL ROLE rockdb_reconciliation;
SELECT 1 / CASE WHEN unaccent('fácil') = 'facil'
  AND similarity('facil', 'facil') = 1 THEN 1 ELSE 0 END;
ROLLBACK;
