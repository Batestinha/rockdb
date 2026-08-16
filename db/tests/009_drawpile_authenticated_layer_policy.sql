\set ON_ERROR_STOP on

BEGIN;

DO $$
DECLARE
  brush_default text;
  brush_constraint text;
  start_topo_definition text;
  mapping_definition text;
BEGIN
  SELECT pg_get_expr(attribute.adbin, attribute.adrelid)
  INTO brush_default
  FROM pg_attribute AS column_row
  JOIN pg_attrdef AS attribute
    ON attribute.adrelid = column_row.attrelid
   AND attribute.adnum = column_row.attnum
  WHERE column_row.attrelid = 'rockdev.topo_lines'::regclass
    AND column_row.attname = 'brush_policy';

  SELECT pg_get_constraintdef(oid)
  INTO brush_constraint
  FROM pg_constraint
  WHERE conrelid = 'rockdev.topo_lines'::regclass
    AND conname = 'topo_lines_brush_policy_check';

  SELECT pg_get_functiondef('rockdev.start_topo(uuid,uuid,text)'::regprocedure)
  INTO start_topo_definition;
  SELECT pg_get_functiondef('rockdev.validate_export_line_mapping()'::regprocedure)
  INTO mapping_definition;

  IF brush_default NOT LIKE '%AUTHENTICATED_ROUTE_BRUSH_ONLY%'
     OR brush_constraint NOT LIKE '%AUTHENTICATED_ROUTE_BRUSH_ONLY%'
     OR start_topo_definition NOT LIKE '%AUTHENTICATED_ROUTE_BRUSH_ONLY%'
     OR mapping_definition NOT LIKE '%AUTHENTICATED_ROUTE_BRUSH_ONLY%' THEN
    RAISE EXCEPTION 'final Drawpile route-layer policy is not authenticated-only';
  END IF;

  IF brush_default LIKE '%TRUSTED_ROUTE_BRUSH_ONLY%'
     OR brush_constraint LIKE '%TRUSTED_ROUTE_BRUSH_ONLY%'
     OR start_topo_definition LIKE '%TRUSTED_ROUTE_BRUSH_ONLY%'
     OR mapping_definition LIKE '%TRUSTED_ROUTE_BRUSH_ONLY%' THEN
    RAISE EXCEPTION 'sticky Drawpile TRUSTED policy remains in the live schema';
  END IF;
END;
$$;

ROLLBACK;
