\set ON_ERROR_STOP on

BEGIN;
SET LOCAL ROLE rockdb_api_write;
SET LOCAL search_path = '';

-- Exercise the same empty path used by pg_restore with the restricted writer.
-- Canonical JSON and line mapping outputs must keep their original formats.
SELECT 1 / CASE WHEN
  catalog.canonical_json_sha256('{"versions":[1,2],"source":"retained"}'::jsonb)
    = pg_catalog.encode(public.digest('{"source":"retained","versions":[1,2]}', 'sha256'), 'hex')
  AND catalog.canonical_json_sha256(NULL::jsonb) IS NULL
  AND catalog.topo_line_evidence_sha256('06000000-0000-4000-8000-000000000001'::uuid)
    = pg_catalog.encode(public.digest(E'TOPOMARE_CATALOG_TOPO_LINE_MAPPING_V1\n', 'sha256'), 'hex')
  THEN 1 ELSE 0 END;
ROLLBACK;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc AS function
    WHERE function.oid IN (
      'catalog.canonical_json_sha256(jsonb)'::regprocedure,
      'catalog.topo_line_evidence_sha256(uuid)'::regprocedure
    ) AND (function.prosecdef OR function.proconfig IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'restore fix must not expand digest execution context';
  END IF;
END;
$$;
