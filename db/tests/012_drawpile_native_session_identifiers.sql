\set ON_ERROR_STOP on

BEGIN;

DO $$
DECLARE
  alias_constraint text;
  ulid_constraint_count integer;
BEGIN
  SELECT pg_get_constraintdef(oid)
  INTO alias_constraint
  FROM pg_constraint
  WHERE conrelid = 'rockdev.drawing_documents'::regclass
    AND conname = 'drawing_documents_session_alias_check';
  IF alias_constraint NOT LIKE '%^topo-[0-9a-f]{19}$%' THEN
    RAISE EXCEPTION 'Drawpile session alias constraint is not provider-compatible';
  END IF;

  SELECT count(*)
  INTO ulid_constraint_count
  FROM pg_constraint
  WHERE connamespace = 'rockdev'::regnamespace
    AND pg_get_constraintdef(oid) LIKE '%^[0-7][0-9a-hjkmnp-tv-z]{25}$%';
  IF ulid_constraint_count <> 6 THEN
    RAISE EXCEPTION 'expected six lowercase native Drawpile ULID constraints, found %',
      ulid_constraint_count;
  END IF;
END;
$$;

ROLLBACK;
