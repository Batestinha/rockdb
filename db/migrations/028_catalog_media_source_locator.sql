-- Catalog copy requests recorded before the exact Rockdev photo source
-- locator cannot be upgraded without changing their immutable request digest.
-- This media boundary has not shipped; refuse ambiguous adoption rather than
-- guessing whether an old ROCKDEV_PHOTO request meant direct or Mergin bytes.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM catalog.media_import_receipts)
     OR EXISTS (SELECT 1 FROM catalog.rockdev_topo_media_checkpoints)
     OR EXISTS (SELECT 1 FROM catalog.media_import_asset_verifications) THEN
    RAISE EXCEPTION
      '028_catalog_media_source_locator refuses pre-028 Catalog media checkpoints; restore the pre-cutover epoch or explicitly replay the reviewed source evidence';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION catalog.validate_media_import_asset_verification()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  checkpoint catalog.rockdev_topo_media_checkpoints%ROWTYPE;
  import_receipt catalog.media_import_receipts%ROWTYPE;
  asset catalog.media_assets%ROWTYPE;
  source_object jsonb;
  expected_request_id uuid;
  expected_request jsonb;
  expected_receipt jsonb;
  parsed_verified_at timestamptz;
BEGIN
  SELECT * INTO checkpoint
  FROM catalog.rockdev_topo_media_checkpoints
  WHERE id = NEW.checkpoint_id
    AND import_receipt_id = NEW.import_receipt_id;

  SELECT * INTO import_receipt
  FROM catalog.media_import_receipts
  WHERE id = NEW.import_receipt_id;

  SELECT * INTO asset
  FROM catalog.media_assets
  WHERE id = NEW.asset_id;

  expected_request_id := catalog.deterministic_uuid_v5(
    CASE NEW.media_role
      WHEN 'ROCKDEV_PHOTO' THEN 'catalog-media-photo-copy-v1'
      WHEN 'DRAWPILE_TOPO_PNG' THEN 'catalog-media-export-copy-v1'
    END,
    checkpoint.proposal_id::text || ':' || import_receipt.request_sha256 || ':' ||
      checkpoint.topo_local_ref
  );

  IF NEW.media_role = 'ROCKDEV_PHOTO' THEN
    SELECT jsonb_build_object(
      'kind', 'ROCKDEV_PHOTO',
      'protectedPhotoId', checkpoint.protected_photo_id::text,
      'blobId', blob.id::text,
      'sourceLocator', CASE submission.source_kind
        WHEN 'DIRECT' THEN jsonb_build_object(
          'kind', 'DIRECT_PROTECTED_UPLOAD',
          'uploadId', upload_intent.id::text
        )
        WHEN 'MERGIN' THEN jsonb_build_object(
          'kind', 'MERGIN_IMPORT',
          'requestId', attachment_import.id::text
        )
      END,
      'objectKey', blob.object_key,
      'sha256', blob.sha256,
      'byteSize', blob.byte_size,
      'mimeType', blob.mime_type,
      'width', blob.width,
      'height', blob.height,
      'canonicalPixelSha256', photo.canonical_pixel_sha256,
      'pixelDecoderSha256', photo.pixel_decoder_sha256
    ) INTO source_object
    FROM rockdev.media_blobs AS blob
    JOIN rockdev.protected_photos AS photo
      ON photo.id = checkpoint.protected_photo_id
     AND photo.blob_id = blob.id
    JOIN rockdev.photo_submissions AS submission
      ON submission.id = photo.submission_id
    LEFT JOIN rockdev.photo_upload_intents AS upload_intent
      ON upload_intent.id = submission.upload_intent_id
    LEFT JOIN rockdev.mergin_attachment_imports AS attachment_import
      ON attachment_import.id = photo.id
     AND attachment_import.photo_submission_id = submission.id
    WHERE blob.id = checkpoint.photo_source_blob_id
      AND (
        (
          submission.source_kind = 'DIRECT'
          AND upload_intent.state = 'COMPLETED'
          AND upload_intent.completed_at IS NOT NULL
          AND upload_intent.expected_sha256 = blob.sha256
          AND upload_intent.expected_byte_size = blob.byte_size
          AND upload_intent.expected_mime_type = blob.mime_type
          AND upload_intent.expected_width = blob.width
          AND upload_intent.expected_height = blob.height
          AND attachment_import.id IS NULL
        )
        OR
        (
          submission.source_kind = 'MERGIN'
          AND upload_intent.id IS NULL
          AND attachment_import.state = 'COMPLETED'
          AND attachment_import.completed_at IS NOT NULL
          AND attachment_import.id = photo.id
          AND attachment_import.derived_sha256 = blob.sha256
          AND attachment_import.derived_byte_size = blob.byte_size
          AND attachment_import.derived_mime_type = blob.mime_type
          AND attachment_import.derived_width = blob.width
          AND attachment_import.derived_height = blob.height
          AND attachment_import.canonical_pixel_sha256 = photo.canonical_pixel_sha256
          AND attachment_import.pixel_decoder_sha256 = photo.pixel_decoder_sha256
          AND attachment_import.source_gateway_receipt #>> '{requestId}' =
              attachment_import.id::text
          AND attachment_import.source_gateway_receipt #>> '{object,objectKey}' =
              blob.object_key
          AND attachment_import.source_gateway_receipt #>> '{object,sha256}' = blob.sha256
        )
      );
  ELSE
    SELECT jsonb_build_object(
      'kind', 'DRAWPILE_TOPO_PNG',
      'drawingDocumentId', checkpoint.drawing_document_id::text,
      'drawingExportBundleId', checkpoint.drawing_export_bundle_id::text,
      'exportArtifactId', checkpoint.drawing_export_artifact_id::text,
      'objectKey', artifact.object_key,
      'sha256', artifact.sha256,
      'byteSize', artifact.byte_size,
      'mimeType', artifact.mime_type,
      'exportBundleSha256', bundle.bundle_sha256,
      'exportManifestSha256', bundle.manifest_sha256,
      'lineMappingSha256', checkpoint.line_mapping_sha256
    ) INTO source_object
    FROM rockdev.drawing_export_bundles AS bundle
    JOIN rockdev.drawing_export_artifacts AS artifact
      ON artifact.id = checkpoint.drawing_export_artifact_id
     AND artifact.bundle_id = bundle.id
     AND artifact.kind = 'PNG'
    WHERE bundle.id = checkpoint.drawing_export_bundle_id;
  END IF;

  expected_request := jsonb_build_object(
    'schemaVersion', NEW.schema_version,
    'requestId', expected_request_id::text,
    'proposalId', checkpoint.proposal_id::text,
    'topoLocalRef', checkpoint.topo_local_ref,
    'source', source_object
  );

  IF jsonb_typeof(NEW.copy_receipt->'verifiedAt') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'media verification receipt has no verifiedAt timestamp'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_import_asset_verification_binding';
  END IF;

  BEGIN
    parsed_verified_at := (NEW.copy_receipt->>'verifiedAt')::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'media verification receipt verifiedAt is not a timestamp'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_import_asset_verification_binding';
  END;

  expected_receipt := jsonb_build_object(
    'schemaVersion', NEW.schema_version,
    'requestId', expected_request_id::text,
    'requestSha256', NEW.copy_request_sha256,
    'catalogObjectKey', asset.object_key,
    'sha256', asset.sha256,
    'byteSize', asset.byte_size,
    'mimeType', asset.mime_type,
    'width', asset.width,
    'height', asset.height,
    'canonicalPixelSha256', asset.canonical_pixel_sha256,
    'pixelDecoderSha256', asset.pixel_decoder_sha256,
    'verifierId', NEW.copy_verifier_id,
    'verifiedAt', NEW.copy_receipt->'verifiedAt',
    'receiptSha256', NEW.copy_receipt_sha256
  );

  IF checkpoint.id IS NULL
     OR import_receipt.id IS NULL
     OR asset.id IS NULL
     OR source_object IS NULL
     OR length(source_object->>'objectKey') NOT BETWEEN 1 AND 1_000
     OR source_object->>'objectKey' !~ '^[A-Za-z0-9][A-Za-z0-9._/-]*$'
     OR EXISTS (
       SELECT 1
       FROM unnest(string_to_array(source_object->>'objectKey', '/')) AS segment(value)
       WHERE segment.value IN ('', '.', '..')
     )
     OR NEW.copy_request IS DISTINCT FROM expected_request
     OR NEW.copy_request_sha256
          <> catalog.canonical_json_sha256(NEW.copy_request)
     OR NEW.copy_receipt IS DISTINCT FROM expected_receipt
     OR NEW.copy_receipt_sha256
          <> catalog.canonical_json_sha256(NEW.copy_receipt - 'receiptSha256')
     OR parsed_verified_at IS DISTINCT FROM NEW.verified_at
     OR NEW.copy_receipt->>'verifiedAt' IS DISTINCT FROM to_char(
       NEW.verified_at AT TIME ZONE 'UTC',
       'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
     )
     OR NEW.recorded_at IS DISTINCT FROM import_receipt.imported_at
     OR NEW.verified_at > NEW.recorded_at
     OR (NEW.media_role = 'ROCKDEV_PHOTO'
         AND NEW.asset_id <> checkpoint.photo_asset_id)
     OR (NEW.media_role = 'DRAWPILE_TOPO_PNG'
         AND (NEW.asset_id <> checkpoint.export_asset_id OR asset.mime_type <> 'image/png')) THEN
    RAISE EXCEPTION 'media verification is not the exact source request and Catalog receipt'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_import_asset_verification_binding';
  END IF;

  RETURN NEW;
END;
$$;
