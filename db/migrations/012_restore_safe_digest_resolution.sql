-- pg_restore deliberately clears search_path while copying retained rows.
-- Bind pgcrypto explicitly so CHECK constraints can validate their canonical
-- hashes during restore. Preserve existing signatures, attributes and grants.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_extension AS extension
    JOIN pg_namespace AS namespace ON namespace.oid = extension.extnamespace
    WHERE extension.extname = 'pgcrypto' AND namespace.nspname = 'public'
  ) THEN
    RAISE EXCEPTION 'RockDB digest helpers require pgcrypto in the public schema';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION catalog.canonical_json_sha256(value jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
AS $$
  SELECT encode(public.digest(convert_to(catalog.canonical_json(value), 'UTF8'), 'sha256'), 'hex');
$$;

CREATE OR REPLACE FUNCTION catalog.topo_line_evidence_sha256(target_checkpoint_id uuid)
RETURNS text
LANGUAGE sql
STABLE
AS $$
  SELECT encode(
    public.digest(
      convert_to(
        'TOPOMARE_CATALOG_TOPO_LINE_MAPPING_V1' || E'\n' || coalesce(
          string_agg(
            catalog.length_prefixed_utf8(line.sort_order::text) || '|' ||
            catalog.length_prefixed_utf8(line.rockdev_line_id::text) || '|' ||
            catalog.length_prefixed_utf8(line.semantic_layer_id) || '|' ||
            catalog.length_prefixed_utf8(line.drawpile_layer_id::text) || '|' ||
            catalog.length_prefixed_utf8(line.problem_reference_kind) || '|' ||
            catalog.length_prefixed_utf8(coalesce(
              line.problem_source_local_ref,
              line.problem_catalog_entity_id::text
            )) || '|' ||
            catalog.length_prefixed_utf8(line.label),
            E'\n' ORDER BY line.sort_order
          ),
          ''
        ),
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  )
  FROM catalog.topo_line_evidence AS line
  WHERE line.checkpoint_id = target_checkpoint_id;
$$;
