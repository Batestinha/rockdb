\set ON_ERROR_STOP on

BEGIN;

DO $test$
DECLARE
  validated_constraint_count integer;
BEGIN
  SELECT count(*)
  INTO validated_constraint_count
  FROM pg_catalog.pg_constraint AS constraint_row
  WHERE constraint_row.conrelid = 'rockdev.drawing_export_artifacts'::regclass
    AND constraint_row.conname =
      'rockdev_drawing_export_png_canonical_object_key'
    AND constraint_row.contype = 'c'
    AND constraint_row.convalidated;

  IF validated_constraint_count <> 1 THEN
    RAISE EXCEPTION 'validated canonical Drawpile PNG object-key constraint is absent';
  END IF;
END;
$test$;

CREATE TEMP TABLE drawpile_png_artifact_shape (
  LIKE rockdev.drawing_export_artifacts INCLUDING CONSTRAINTS
);

INSERT INTO drawpile_png_artifact_shape (
  id, bundle_id, kind, object_key, sha256,
  byte_size, mime_type, created_at
) VALUES
  (
    '27000000-0000-4000-8000-000000000001',
    '27000000-0000-4000-8000-000000000010',
    'PNG', 'sha256/aa/' || repeat('a', 64), repeat('a', 64),
    128, 'image/png', clock_timestamp()
  ),
  (
    '27000000-0000-4000-8000-000000000002',
    '27000000-0000-4000-8000-000000000010',
    'RAW_DPREC', 'drawpile/raw/session.dprec', repeat('b', 64),
    256, 'application/octet-stream', clock_timestamp()
  );

DO $test$
DECLARE
  rejected_constraint text;
BEGIN
  BEGIN
    INSERT INTO drawpile_png_artifact_shape (
      id, bundle_id, kind, object_key, sha256,
      byte_size, mime_type, created_at
    ) VALUES (
      '27000000-0000-4000-8000-000000000003',
      '27000000-0000-4000-8000-000000000010',
      'PNG', 'exports/topo.png', repeat('c', 64),
      512, 'image/png', clock_timestamp()
    );
    RAISE EXCEPTION 'expected noncanonical Drawpile PNG object-key rejection';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS rejected_constraint = CONSTRAINT_NAME;
    IF rejected_constraint IS DISTINCT FROM
      'rockdev_drawing_export_png_canonical_object_key' THEN
      RAISE EXCEPTION
        'noncanonical Drawpile PNG was rejected by unexpected constraint %',
        rejected_constraint;
    END IF;
  END;

  IF (SELECT count(*) FROM drawpile_png_artifact_shape) <> 2 THEN
    RAISE EXCEPTION 'rejected Drawpile PNG changed the fixture row set';
  END IF;
END;
$test$;

ROLLBACK;
