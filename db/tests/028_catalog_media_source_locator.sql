\set ON_ERROR_STOP on

BEGIN;

DO $test$
DECLARE
  validator_definition text;
  trigger_count integer;
  required_fragment text;
BEGIN
  SELECT pg_get_functiondef(
    'catalog.validate_media_import_asset_verification()'::regprocedure
  ) INTO validator_definition;

  FOREACH required_fragment IN ARRAY ARRAY[
    '''sourceLocator''',
    '''DIRECT_PROTECTED_UPLOAD''',
    '''uploadId''',
    '''MERGIN_IMPORT''',
    '''requestId''',
    'rockdev.photo_submissions',
    'rockdev.photo_upload_intents',
    'rockdev.mergin_attachment_imports',
    'upload_intent.state = ''COMPLETED''',
    'attachment_import.state = ''COMPLETED''',
    'attachment_import.id = photo.id',
    'attachment_import.source_gateway_receipt'
  ] LOOP
    IF position(required_fragment IN validator_definition) = 0 THEN
      RAISE EXCEPTION
        'Catalog verification trigger is missing source-locator fragment %',
        required_fragment;
    END IF;
  END LOOP;

  IF position('COALESCE' IN upper(validator_definition)) > 0
     OR position('sourceLocator' IN validator_definition) = 0 THEN
    RAISE EXCEPTION 'Catalog source locator contains a fallback or is absent';
  END IF;

  SELECT count(*) INTO trigger_count
  FROM pg_trigger AS trigger_row
  WHERE trigger_row.tgrelid = 'catalog.media_import_asset_verifications'::regclass
    AND trigger_row.tgname = 'catalog_media_import_asset_verification_valid'
    AND trigger_row.tgfoid =
      'catalog.validate_media_import_asset_verification()'::regprocedure
    AND trigger_row.tgdeferrable
    AND trigger_row.tginitdeferred;
  IF trigger_count <> 1 THEN
    RAISE EXCEPTION 'exact deferred Catalog verification trigger is absent';
  END IF;
END;
$test$;

ROLLBACK;
