\set ON_ERROR_STOP on

BEGIN;

INSERT INTO iam.principals (id, kind)
VALUES ('22000000-0000-4000-8000-000000000001', 'USER');
INSERT INTO iam.users (id, status, display_name)
VALUES ('22000000-0000-4000-8000-000000000001', 'ACTIVE', 'Catalog media invariant test');

DO $test$
DECLARE
  attempted_at timestamptz;
  forged_result jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM iam.role_permissions AS binding
    JOIN iam.roles AS role ON role.id = binding.role_id
    WHERE role.application_key = 'catalog'
      AND role.key = 'curator'
      AND binding.permission_key = 'catalog.media_import'
  ) THEN
    RAISE EXCEPTION 'Catalog curator lacks the media import permission';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'catalog'
      AND table_name = 'topos'
      AND column_name = 'media_checkpoint_id'
      AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'Catalog topo checkpoint column is not mandatory';
  END IF;

  BEGIN
    INSERT INTO catalog.media_assets (
      id, object_key, sha256, mime_type, byte_size, width, height,
      created_by, canonical_pixel_sha256, pixel_decoder_sha256
    ) VALUES (
      '22000000-0000-4000-8000-000000000010',
      'catalog/sha256/ff/' || repeat('a', 64), repeat('a', 64),
      'image/jpeg', 100, 10, 10,
      '22000000-0000-4000-8000-000000000001',
      repeat('b', 64), repeat('c', 64)
    );
    RAISE EXCEPTION 'expected non-content-addressed Catalog key rejection';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM = 'expected non-content-addressed Catalog key rejection' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    INSERT INTO catalog.media_assets (
      id, object_key, sha256, mime_type, byte_size, width, height,
      created_by, canonical_pixel_sha256, pixel_decoder_sha256
    ) VALUES (
      '22000000-0000-4000-8000-000000000011',
      'catalog/sha256/aa/' || repeat('a', 64), repeat('a', 64),
      'image/jpeg', 100, 10, 10,
      '22000000-0000-4000-8000-000000000001',
      repeat('b', 64), repeat('c', 64)
    );
    SET CONSTRAINTS catalog.catalog_media_asset_checkpoint_required IMMEDIATE;
    RAISE EXCEPTION 'expected orphan Catalog media asset rejection';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM = 'expected orphan Catalog media asset rejection' THEN
      RAISE;
    END IF;
  END;

  INSERT INTO catalog.publication_proposals (
    id, source_system, source_record_id, source_version,
    idempotency_key, schema_version, submitted_by, payload, payload_sha256
  ) VALUES (
    '22000000-0000-4000-8000-000000000020', 'ROCKDEV',
    'site:forged-media-receipt', 'aggregate:1:visibility:MEMBERS',
    'forged-media-receipt', 1,
    '22000000-0000-4000-8000-000000000001', '{}'::jsonb, repeat('f', 64)
  );

  BEGIN
    attempted_at := clock_timestamp();
    forged_result := jsonb_build_object(
      'schemaVersion', 1,
      'proposalId', '22000000-0000-4000-8000-000000000020',
      'requestSha256', repeat('d', 64),
      'importedByUserId', '22000000-0000-4000-8000-000000000001',
      'importedAt', to_char(
        attempted_at AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
      ),
      'checkpoints', jsonb_build_array(jsonb_build_object(
        'checkpointId', '22000000-0000-4000-8000-000000000021'
      ))
    );
    INSERT INTO catalog.media_import_receipts (
      id, proposal_id, schema_version, idempotency_key,
      request_sha256, result, result_sha256, imported_by, imported_at
    ) VALUES (
      '22000000-0000-4000-8000-000000000022',
      '22000000-0000-4000-8000-000000000020', 1, 'forged-import',
      repeat('d', 64), forged_result,
      catalog.canonical_json_sha256(forged_result),
      '22000000-0000-4000-8000-000000000001', attempted_at
    );
    SET CONSTRAINTS catalog.catalog_media_import_receipt_valid IMMEDIATE;
    RAISE EXCEPTION 'expected unrelated media receipt rejection';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM = 'expected unrelated media receipt rejection' THEN
      RAISE;
    END IF;
  END;
END;
$test$;

ROLLBACK;
