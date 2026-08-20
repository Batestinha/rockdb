\set ON_ERROR_STOP on

DO $$
DECLARE cross_domain_fk_count integer;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname IN ('iam', 'rockdev')) THEN
    RAISE EXCEPTION 'RockDB database contains a foreign domain schema';
  END IF;
  SELECT count(*) INTO cross_domain_fk_count
  FROM pg_constraint AS constraint_row
  JOIN pg_class AS source_table ON source_table.oid = constraint_row.conrelid
  JOIN pg_namespace AS source_schema ON source_schema.oid = source_table.relnamespace
  JOIN pg_class AS target_table ON target_table.oid = constraint_row.confrelid
  JOIN pg_namespace AS target_schema ON target_schema.oid = target_table.relnamespace
  WHERE constraint_row.contype = 'f'
    AND source_schema.nspname IN ('catalog', 'audit', 'rockdb')
    AND target_schema.nspname NOT IN ('catalog', 'audit', 'rockdb');
  IF cross_domain_fk_count <> 0 THEN
    RAISE EXCEPTION 'RockDB contains a cross-domain foreign key';
  END IF;
  IF to_regclass('catalog.publication_proposals') IS NULL
     OR to_regclass('catalog.topo_media_checkpoints') IS NULL
     OR to_regclass('catalog.media_reconciliation_runs') IS NULL THEN
    RAISE EXCEPTION 'RockDB canonical catalog vertical is incomplete';
  END IF;
END;
$$;
