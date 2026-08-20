-- Drawpile PNG evidence is immutable and must already identify the canonical
-- source-CAS object before Catalog media import can be enabled.  Refuse legacy
-- or malformed rows; never normalize immutable artifact evidence in place.
LOCK TABLE rockdev.drawing_export_artifacts IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  conflicting_artifact_id uuid;
BEGIN
  SELECT artifact.id
  INTO conflicting_artifact_id
  FROM rockdev.drawing_export_artifacts AS artifact
  WHERE artifact.kind = 'PNG'::rockdev.export_artifact_kind
    AND artifact.object_key IS DISTINCT FROM
      'sha256/' || left(artifact.sha256, 2) || '/' || artifact.sha256
  ORDER BY artifact.id
  LIMIT 1;

  IF conflicting_artifact_id IS NOT NULL THEN
    RAISE EXCEPTION
      '027_drawpile_png_object_key found noncanonical immutable PNG artifact %',
      conflicting_artifact_id
      USING
        ERRCODE = '23514',
        CONSTRAINT = 'rockdev_drawing_export_png_canonical_object_key';
  END IF;
END;
$$;

ALTER TABLE rockdev.drawing_export_artifacts
  ADD CONSTRAINT rockdev_drawing_export_png_canonical_object_key CHECK (
    kind <> 'PNG'::rockdev.export_artifact_kind
    OR object_key = 'sha256/' || left(sha256, 2) || '/' || sha256
  );

COMMENT ON CONSTRAINT rockdev_drawing_export_png_canonical_object_key
ON rockdev.drawing_export_artifacts IS
  'Binds immutable Drawpile PNG evidence to its digest-derived source-CAS object key.';
