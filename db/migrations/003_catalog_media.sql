CREATE TYPE catalog.media_import_asset_role AS ENUM (
  'ROCKDEV_PHOTO', 'DRAWPILE_TOPO_PNG'
);

CREATE TABLE catalog.media_import_receipts (
  id uuid PRIMARY KEY,
  proposal_id uuid NOT NULL UNIQUE
    REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  schema_version integer NOT NULL CHECK (schema_version = 1),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 255),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  result_sha256 text NOT NULL CHECK (
    result_sha256 ~ '^[a-f0-9]{64}$'
    AND result_sha256 = catalog.canonical_json_sha256(result)
  ),
  imported_by uuid NOT NULL,
  authorization_decision_id uuid NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  rockdev_evidence jsonb NOT NULL CHECK (jsonb_typeof(rockdev_evidence) = 'object'),
  rockdev_evidence_sha256 text NOT NULL CHECK (
    rockdev_evidence_sha256 ~ '^[a-f0-9]{64}$'
    AND rockdev_evidence_sha256 IS NOT DISTINCT FROM rockdev_evidence->>'evidenceSha256'
    AND rockdev_evidence_sha256 =
      catalog.canonical_json_sha256(rockdev_evidence - 'evidenceSha256')
  ),
  UNIQUE (proposal_id, idempotency_key),
  UNIQUE (id, proposal_id),
  FOREIGN KEY (authorization_decision_id, imported_by)
    REFERENCES catalog.actor_snapshots (provider_decision_id, topomare_user_id)
    ON DELETE RESTRICT
);

CREATE TABLE catalog.topo_media_checkpoints (
  id uuid PRIMARY KEY,
  import_receipt_id uuid NOT NULL,
  proposal_id uuid NOT NULL REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  topo_local_ref text NOT NULL CHECK (length(topo_local_ref) BETWEEN 1 AND 255),
  source_snapshot_id uuid NOT NULL,
  protected_photo_id uuid NOT NULL,
  photo_source_blob_id uuid NOT NULL,
  drawing_document_id uuid NOT NULL,
  drawing_export_bundle_id uuid NOT NULL,
  drawing_export_artifact_id uuid NOT NULL,
  photo_asset_id uuid NOT NULL REFERENCES catalog.media_assets(id) ON DELETE RESTRICT,
  export_asset_id uuid NOT NULL REFERENCES catalog.media_assets(id) ON DELETE RESTRICT,
  photo_blob_sha256 text NOT NULL CHECK (photo_blob_sha256 ~ '^[a-f0-9]{64}$'),
  background_pixel_sha256 text NOT NULL CHECK (background_pixel_sha256 ~ '^[a-f0-9]{64}$'),
  export_bundle_sha256 text NOT NULL CHECK (export_bundle_sha256 ~ '^[a-f0-9]{64}$'),
  export_manifest_sha256 text NOT NULL CHECK (export_manifest_sha256 ~ '^[a-f0-9]{64}$'),
  export_artifact_sha256 text NOT NULL CHECK (export_artifact_sha256 ~ '^[a-f0-9]{64}$'),
  line_mapping_sha256 text NOT NULL CHECK (line_mapping_sha256 ~ '^[a-f0-9]{64}$'),
  rockdev_evidence_sha256 text NOT NULL CHECK (rockdev_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (proposal_id, topo_local_ref),
  UNIQUE (import_receipt_id, topo_local_ref),
  UNIQUE (id, import_receipt_id),
  UNIQUE (id, proposal_id),
  FOREIGN KEY (import_receipt_id, proposal_id)
    REFERENCES catalog.media_import_receipts(id, proposal_id) ON DELETE RESTRICT
);
CREATE INDEX catalog_topo_media_checkpoint_photo_source_idx
ON catalog.topo_media_checkpoints (photo_source_blob_id);

CREATE TABLE catalog.topo_line_evidence (
  checkpoint_id uuid NOT NULL
    REFERENCES catalog.topo_media_checkpoints(id) ON DELETE RESTRICT,
  rockdev_line_id uuid NOT NULL,
  semantic_layer_id text NOT NULL CHECK (length(semantic_layer_id) BETWEEN 1 AND 255),
  drawpile_layer_id bigint NOT NULL CHECK (drawpile_layer_id BETWEEN 1 AND 8388607),
  problem_reference_kind text NOT NULL CHECK (problem_reference_kind IN ('SOURCE', 'CATALOG')),
  problem_source_local_ref text CHECK (
    problem_source_local_ref IS NULL OR length(problem_source_local_ref) BETWEEN 1 AND 255
  ),
  problem_catalog_entity_id uuid,
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  sort_order integer NOT NULL CHECK (sort_order BETWEEN 0 AND 999),
  PRIMARY KEY (checkpoint_id, rockdev_line_id),
  UNIQUE (checkpoint_id, semantic_layer_id),
  UNIQUE (checkpoint_id, drawpile_layer_id),
  UNIQUE (checkpoint_id, sort_order),
  CHECK (
    (problem_reference_kind = 'SOURCE'
      AND problem_source_local_ref IS NOT NULL
      AND problem_catalog_entity_id IS NULL)
    OR
    (problem_reference_kind = 'CATALOG'
      AND problem_source_local_ref IS NULL
      AND problem_catalog_entity_id IS NOT NULL)
  )
);

CREATE TABLE catalog.media_import_asset_verifications (
  checkpoint_id uuid NOT NULL,
  import_receipt_id uuid NOT NULL,
  media_role catalog.media_import_asset_role NOT NULL,
  asset_id uuid NOT NULL REFERENCES catalog.media_assets(id) ON DELETE RESTRICT,
  schema_version integer NOT NULL CHECK (schema_version = 1),
  rights_statement text NOT NULL CHECK (length(btrim(rights_statement)) BETWEEN 1 AND 2_000),
  copy_request jsonb NOT NULL CHECK (jsonb_typeof(copy_request) = 'object'),
  copy_request_sha256 text NOT NULL CHECK (
    copy_request_sha256 ~ '^[a-f0-9]{64}$'
    AND copy_request_sha256 = catalog.canonical_json_sha256(copy_request)
  ),
  copy_receipt jsonb NOT NULL CHECK (jsonb_typeof(copy_receipt) = 'object'),
  copy_receipt_sha256 text NOT NULL UNIQUE CHECK (
    copy_receipt_sha256 ~ '^[a-f0-9]{64}$'
    AND copy_receipt_sha256 IS NOT DISTINCT FROM copy_receipt->>'receiptSha256'
    AND copy_receipt_sha256 =
      catalog.canonical_json_sha256(copy_receipt - 'receiptSha256')
  ),
  copy_verifier_id text NOT NULL CHECK (
    length(copy_verifier_id) BETWEEN 1 AND 255
    AND copy_verifier_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
  ),
  verified_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (checkpoint_id, media_role),
  UNIQUE (copy_request_sha256),
  FOREIGN KEY (checkpoint_id, import_receipt_id)
    REFERENCES catalog.topo_media_checkpoints(id, import_receipt_id) ON DELETE RESTRICT,
  CHECK (verified_at <= recorded_at)
);

CREATE FUNCTION catalog.validate_media_import_asset_verification()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  checkpoint catalog.topo_media_checkpoints%ROWTYPE;
  import_receipt catalog.media_import_receipts%ROWTYPE;
  asset catalog.media_assets%ROWTYPE;
  proposal_submitted_at timestamptz;
  source jsonb;
  source_locator jsonb;
  provider_source jsonb;
  receipt_verified_at timestamptz;
BEGIN
  SELECT * INTO checkpoint
  FROM catalog.topo_media_checkpoints
  WHERE id = NEW.checkpoint_id AND import_receipt_id = NEW.import_receipt_id;
  SELECT * INTO import_receipt
  FROM catalog.media_import_receipts
  WHERE id = NEW.import_receipt_id;
  SELECT submitted_at INTO proposal_submitted_at
  FROM catalog.publication_proposals
  WHERE id = checkpoint.proposal_id;
  SELECT * INTO asset FROM catalog.media_assets WHERE id = NEW.asset_id;
  source := NEW.copy_request->'source';
  SELECT CASE NEW.media_role
           WHEN 'ROCKDEV_PHOTO' THEN topo.value->'photoSource'
           ELSE topo.value->'exportSource'
         END
  INTO provider_source
  FROM catalog.media_import_receipts AS receipt,
       jsonb_array_elements(receipt.rockdev_evidence->'topos') AS topo(value)
  WHERE receipt.id = NEW.import_receipt_id
    AND topo.value->>'localRef' = checkpoint.topo_local_ref;
  BEGIN
    receipt_verified_at := (NEW.copy_receipt->>'verifiedAt')::timestamptz;
  EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
    RAISE EXCEPTION 'catalog media receipt verification time is invalid'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_copy_evidence_binding';
  END;
  IF checkpoint.id IS NULL
     OR import_receipt.id IS NULL
     OR asset.id IS NULL
     OR NEW.copy_request - ARRAY[
       'schemaVersion', 'requestId', 'proposalId', 'topoLocalRef', 'source'
     ] <> '{}'::jsonb
     OR (SELECT count(*) FROM jsonb_object_keys(NEW.copy_request)) <> 5
     OR jsonb_typeof(NEW.copy_request->'schemaVersion') IS DISTINCT FROM 'number'
     OR NEW.copy_request->>'schemaVersion' IS DISTINCT FROM '1'
     OR jsonb_typeof(NEW.copy_request->'requestId') IS DISTINCT FROM 'string'
     OR NEW.copy_request->>'requestId' !~
       '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR NEW.copy_request->>'proposalId' IS DISTINCT FROM checkpoint.proposal_id::text
     OR NEW.copy_request->>'topoLocalRef' IS DISTINCT FROM checkpoint.topo_local_ref
     OR jsonb_typeof(source) IS DISTINCT FROM 'object'
     OR source IS DISTINCT FROM provider_source
     OR NEW.copy_receipt - ARRAY[
       'schemaVersion', 'requestId', 'requestSha256', 'catalogObjectKey',
       'sha256', 'byteSize', 'mimeType', 'width', 'height',
       'canonicalPixelSha256', 'pixelDecoderSha256', 'verifierId',
       'verifiedAt', 'receiptSha256'
     ] <> '{}'::jsonb
     OR (SELECT count(*) FROM jsonb_object_keys(NEW.copy_receipt)) <> 14
     OR jsonb_typeof(NEW.copy_receipt->'schemaVersion') IS DISTINCT FROM 'number'
     OR NEW.copy_receipt->>'schemaVersion' IS DISTINCT FROM '1'
     OR NEW.copy_receipt->>'requestId' IS DISTINCT FROM NEW.copy_request->>'requestId'
     OR NEW.copy_receipt->>'requestSha256' IS DISTINCT FROM NEW.copy_request_sha256
     OR NEW.copy_receipt->>'catalogObjectKey' IS DISTINCT FROM asset.object_key
     OR NEW.copy_receipt->>'sha256' IS DISTINCT FROM asset.sha256
     OR jsonb_typeof(NEW.copy_receipt->'byteSize') IS DISTINCT FROM 'number'
     OR NEW.copy_receipt->>'byteSize' IS DISTINCT FROM asset.byte_size::text
     OR NEW.copy_receipt->>'mimeType' IS DISTINCT FROM asset.mime_type
     OR jsonb_typeof(NEW.copy_receipt->'width') IS DISTINCT FROM 'number'
     OR NEW.copy_receipt->>'width' IS DISTINCT FROM asset.width::text
     OR jsonb_typeof(NEW.copy_receipt->'height') IS DISTINCT FROM 'number'
     OR NEW.copy_receipt->>'height' IS DISTINCT FROM asset.height::text
     OR NEW.copy_receipt->>'canonicalPixelSha256' IS DISTINCT FROM asset.canonical_pixel_sha256
     OR NEW.copy_receipt->>'pixelDecoderSha256' IS DISTINCT FROM asset.pixel_decoder_sha256
     OR NEW.copy_receipt->>'verifierId' IS DISTINCT FROM NEW.copy_verifier_id
     OR jsonb_typeof(NEW.copy_receipt->'verifiedAt') IS DISTINCT FROM 'string'
     OR NEW.copy_receipt->>'receiptSha256' IS DISTINCT FROM NEW.copy_receipt_sha256
     OR receipt_verified_at IS DISTINCT FROM NEW.verified_at
     OR NEW.copy_receipt->>'verifiedAt' IS DISTINCT FROM to_char(
       NEW.verified_at AT TIME ZONE 'UTC',
       'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
     )
     OR NEW.recorded_at IS DISTINCT FROM import_receipt.imported_at
     OR proposal_submitted_at IS NULL
     OR NEW.verified_at < proposal_submitted_at
     OR NEW.verified_at > import_receipt.imported_at
     OR source->>'sha256' IS DISTINCT FROM asset.sha256
     OR jsonb_typeof(source->'byteSize') IS DISTINCT FROM 'number'
     OR source->>'byteSize' IS DISTINCT FROM asset.byte_size::text
     OR source->>'mimeType' IS DISTINCT FROM asset.mime_type THEN
    RAISE EXCEPTION 'catalog media copy evidence is not request/checkpoint/asset bound'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_copy_evidence_binding';
  END IF;

  IF NEW.media_role = 'ROCKDEV_PHOTO' THEN
    source_locator := source->'sourceLocator';
    IF NEW.asset_id IS DISTINCT FROM checkpoint.photo_asset_id
       OR source - ARRAY[
         'kind', 'protectedPhotoId', 'blobId', 'sourceLocator', 'objectKey',
         'sha256', 'byteSize', 'mimeType', 'width', 'height',
         'canonicalPixelSha256', 'pixelDecoderSha256'
       ] <> '{}'::jsonb
       OR (SELECT count(*) FROM jsonb_object_keys(source)) <> 12
       OR source->>'kind' IS DISTINCT FROM 'ROCKDEV_PHOTO'
       OR source->>'protectedPhotoId' IS DISTINCT FROM checkpoint.protected_photo_id::text
       OR source->>'blobId' IS DISTINCT FROM checkpoint.photo_source_blob_id::text
       OR source->>'sha256' IS DISTINCT FROM checkpoint.photo_blob_sha256
       OR jsonb_typeof(source->'objectKey') IS DISTINCT FROM 'string'
       OR length(source->>'objectKey') NOT BETWEEN 1 AND 1_000
       OR source->>'objectKey' !~ '^[A-Za-z0-9][A-Za-z0-9._/-]*$'
       OR EXISTS (
         SELECT 1
         FROM unnest(string_to_array(source->>'objectKey', '/')) AS segment(value)
         WHERE segment.value IN ('', '.', '..')
       )
       OR jsonb_typeof(source->'width') IS DISTINCT FROM 'number'
       OR source->>'width' IS DISTINCT FROM asset.width::text
       OR jsonb_typeof(source->'height') IS DISTINCT FROM 'number'
       OR source->>'height' IS DISTINCT FROM asset.height::text
       OR source->>'canonicalPixelSha256' IS DISTINCT FROM checkpoint.background_pixel_sha256
       OR source->>'canonicalPixelSha256' IS DISTINCT FROM asset.canonical_pixel_sha256
       OR source->>'pixelDecoderSha256' IS DISTINCT FROM asset.pixel_decoder_sha256
       OR jsonb_typeof(source_locator) IS DISTINCT FROM 'object'
       OR NOT (
         (
           source_locator->>'kind' IS NOT DISTINCT FROM 'MERGIN_IMPORT'
           AND source_locator - ARRAY['kind', 'requestId'] = '{}'::jsonb
           AND (SELECT count(*) FROM jsonb_object_keys(source_locator)) = 2
           AND jsonb_typeof(source_locator->'requestId') = 'string'
           AND source_locator->>'requestId' ~
             '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
         ) OR (
           source_locator->>'kind' IS NOT DISTINCT FROM 'DIRECT_PROTECTED_UPLOAD'
           AND source_locator - ARRAY['kind', 'uploadId'] = '{}'::jsonb
           AND (SELECT count(*) FROM jsonb_object_keys(source_locator)) = 2
           AND jsonb_typeof(source_locator->'uploadId') = 'string'
           AND source_locator->>'uploadId' ~
             '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
         )
       ) THEN
      RAISE EXCEPTION 'Rockdev photo copy evidence is not checkpoint bound'
        USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_photo_evidence_binding';
    END IF;
  ELSE
    IF NEW.asset_id IS DISTINCT FROM checkpoint.export_asset_id
       OR source - ARRAY[
         'kind', 'drawingDocumentId', 'drawingExportBundleId', 'exportArtifactId',
         'objectKey', 'sha256', 'byteSize', 'mimeType', 'exportBundleSha256',
         'exportManifestSha256', 'lineMappingSha256'
       ] <> '{}'::jsonb
       OR (SELECT count(*) FROM jsonb_object_keys(source)) <> 11
       OR source->>'kind' IS DISTINCT FROM 'DRAWPILE_TOPO_PNG'
       OR source->>'drawingDocumentId' IS DISTINCT FROM checkpoint.drawing_document_id::text
       OR source->>'drawingExportBundleId' IS DISTINCT FROM checkpoint.drawing_export_bundle_id::text
       OR source->>'exportArtifactId' IS DISTINCT FROM checkpoint.drawing_export_artifact_id::text
       OR source->>'sha256' IS DISTINCT FROM checkpoint.export_artifact_sha256
       OR source->>'objectKey' IS DISTINCT FROM
         ('sha256/' || left(asset.sha256, 2) || '/' || asset.sha256)
       OR source->>'mimeType' IS DISTINCT FROM 'image/png'
       OR source->>'exportBundleSha256' IS DISTINCT FROM checkpoint.export_bundle_sha256
       OR source->>'exportManifestSha256' IS DISTINCT FROM checkpoint.export_manifest_sha256
       OR source->>'lineMappingSha256' IS DISTINCT FROM checkpoint.line_mapping_sha256 THEN
      RAISE EXCEPTION 'Drawpile export copy evidence is not checkpoint bound'
        USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_export_evidence_binding';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER catalog_media_import_asset_verification_valid
AFTER INSERT ON catalog.media_import_asset_verifications
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_media_import_asset_verification();

CREATE FUNCTION catalog.validate_media_import_receipt()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  result_imported_at timestamptz;
  evidence_generated_at timestamptz;
  evidence_expires_at timestamptz;
  proposal catalog.publication_proposals%ROWTYPE;
  reconstructed_request_sha256 text;
BEGIN
  SELECT * INTO proposal
  FROM catalog.publication_proposals WHERE id = NEW.proposal_id;
  IF proposal.id IS NULL
     OR proposal.source_system IS DISTINCT FROM 'ROCKDEV'
     OR proposal.state NOT IN ('SUBMITTED', 'IN_REVIEW')
     OR NEW.imported_at < proposal.submitted_at
     OR NEW.imported_at > clock_timestamp() + interval '1 minute'
     OR NEW.result - ARRAY[
       'schemaVersion', 'proposalId', 'requestSha256',
       'importedByUserId', 'importedAt', 'checkpoints'
     ] <> '{}'::jsonb
     OR (SELECT count(*) FROM jsonb_object_keys(NEW.result)) <> 6
     OR jsonb_typeof(NEW.result->'schemaVersion') IS DISTINCT FROM 'number'
     OR NEW.result->>'schemaVersion' IS DISTINCT FROM '1'
     OR NEW.result->>'proposalId' IS DISTINCT FROM NEW.proposal_id::text
     OR NEW.result->>'requestSha256' IS DISTINCT FROM NEW.request_sha256
     OR NEW.result->>'importedByUserId' IS DISTINCT FROM NEW.imported_by::text
     OR jsonb_typeof(NEW.result->'importedAt') IS DISTINCT FROM 'string'
     OR jsonb_typeof(NEW.result->'checkpoints') IS DISTINCT FROM 'array'
     OR jsonb_array_length(NEW.result->'checkpoints') NOT BETWEEN 1 AND 4
     OR NEW.rockdev_evidence - ARRAY[
       'schemaVersion', 'contract', 'requestId', 'proposalId',
       'proposalPayloadSha256', 'generatedAt', 'expiresAt', 'topos',
       'evidenceSha256'
     ] <> '{}'::jsonb
     OR (SELECT count(*) FROM jsonb_object_keys(NEW.rockdev_evidence)) <> 9
     OR jsonb_typeof(NEW.rockdev_evidence->'schemaVersion') IS DISTINCT FROM 'number'
     OR NEW.rockdev_evidence->>'schemaVersion' IS DISTINCT FROM '1'
     OR NEW.rockdev_evidence->>'contract' IS DISTINCT FROM
       'topomare.rockdev.catalog-evidence.v1'
     OR jsonb_typeof(NEW.rockdev_evidence->'requestId') IS DISTINCT FROM 'string'
     OR NEW.rockdev_evidence->>'requestId' !~
       '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR NEW.rockdev_evidence->>'proposalId' IS DISTINCT FROM NEW.proposal_id::text
     OR NEW.rockdev_evidence->>'proposalPayloadSha256' IS DISTINCT FROM proposal.payload_sha256
     OR jsonb_typeof(NEW.rockdev_evidence->'generatedAt') IS DISTINCT FROM 'string'
     OR jsonb_typeof(NEW.rockdev_evidence->'expiresAt') IS DISTINCT FROM 'string'
     OR jsonb_typeof(NEW.rockdev_evidence->'topos') IS DISTINCT FROM 'array'
     OR jsonb_array_length(NEW.rockdev_evidence->'topos') NOT BETWEEN 1 AND 4
     OR NEW.rockdev_evidence->>'evidenceSha256' IS DISTINCT FROM
        NEW.rockdev_evidence_sha256
     OR (SELECT count(DISTINCT topo.value->>'localRef')
         FROM jsonb_array_elements(NEW.rockdev_evidence->'topos') AS topo(value)) <>
        jsonb_array_length(NEW.rockdev_evidence->'topos') THEN
    RAISE EXCEPTION 'catalog media import result shape/identity is invalid'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_import_result_binding';
  END IF;
  BEGIN
    result_imported_at := (NEW.result->>'importedAt')::timestamptz;
    evidence_generated_at := (NEW.rockdev_evidence->>'generatedAt')::timestamptz;
    evidence_expires_at := (NEW.rockdev_evidence->>'expiresAt')::timestamptz;
  EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
    RAISE EXCEPTION 'catalog media import result time is invalid'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_import_result_binding';
  END;
  IF result_imported_at IS DISTINCT FROM NEW.imported_at
     OR NEW.result->>'importedAt' IS DISTINCT FROM to_char(
       NEW.imported_at AT TIME ZONE 'UTC',
       'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
     )
     OR evidence_generated_at IS NULL
     OR evidence_expires_at IS NULL
     OR evidence_generated_at < proposal.submitted_at
     OR evidence_generated_at > NEW.imported_at
     OR evidence_expires_at <= NEW.imported_at
     OR evidence_expires_at <= evidence_generated_at
     OR evidence_expires_at - evidence_generated_at > interval '5 minutes'
     OR (SELECT count(*) FROM catalog.topo_media_checkpoints
         WHERE import_receipt_id = NEW.id) <>
        jsonb_array_length(NEW.result->'checkpoints')
     OR (SELECT count(DISTINCT entry.value->>'checkpointId')
         FROM jsonb_array_elements(NEW.result->'checkpoints') AS entry(value)) <>
        jsonb_array_length(NEW.result->'checkpoints')
     OR EXISTS (
       SELECT 1
       FROM (
         SELECT entry.value, entry.ordinal,
                lag(entry.value->>'localRef') OVER (ORDER BY entry.ordinal) AS prior_local_ref
         FROM jsonb_array_elements(NEW.result->'checkpoints')
           WITH ORDINALITY AS entry(value, ordinal)
       ) AS ordered
       LEFT JOIN catalog.topo_media_checkpoints AS checkpoint
         ON checkpoint.id::text = ordered.value->>'checkpointId'
        AND checkpoint.import_receipt_id = NEW.id
       LEFT JOIN catalog.media_import_asset_verifications AS photo_verification
         ON photo_verification.checkpoint_id = checkpoint.id
        AND photo_verification.media_role = 'ROCKDEV_PHOTO'
       LEFT JOIN catalog.media_import_asset_verifications AS export_verification
         ON export_verification.checkpoint_id = checkpoint.id
        AND export_verification.media_role = 'DRAWPILE_TOPO_PNG'
       WHERE ordered.value - ARRAY[
           'checkpointId', 'localRef', 'photoAssetId', 'exportAssetId',
           'protectedPhotoId', 'photoBlobSha256', 'backgroundPixelSha256',
           'drawingDocumentId', 'drawingExportBundleId', 'exportBundleSha256',
           'exportManifestSha256', 'exportArtifactSha256', 'lineMappingSha256',
           'photoRightsStatement', 'exportRightsStatement'
         ] <> '{}'::jsonb
          OR (SELECT count(*) FROM jsonb_object_keys(ordered.value)) <> 15
          OR checkpoint.id IS NULL
          OR ordered.value->>'localRef' IS DISTINCT FROM checkpoint.topo_local_ref
          OR ordered.value->>'photoAssetId' IS DISTINCT FROM checkpoint.photo_asset_id::text
          OR ordered.value->>'exportAssetId' IS DISTINCT FROM checkpoint.export_asset_id::text
          OR ordered.value->>'protectedPhotoId' IS DISTINCT FROM checkpoint.protected_photo_id::text
          OR ordered.value->>'photoBlobSha256' IS DISTINCT FROM checkpoint.photo_blob_sha256
          OR ordered.value->>'backgroundPixelSha256' IS DISTINCT FROM checkpoint.background_pixel_sha256
          OR ordered.value->>'drawingDocumentId' IS DISTINCT FROM checkpoint.drawing_document_id::text
          OR ordered.value->>'drawingExportBundleId' IS DISTINCT FROM checkpoint.drawing_export_bundle_id::text
          OR ordered.value->>'exportBundleSha256' IS DISTINCT FROM checkpoint.export_bundle_sha256
          OR ordered.value->>'exportManifestSha256' IS DISTINCT FROM checkpoint.export_manifest_sha256
          OR ordered.value->>'exportArtifactSha256' IS DISTINCT FROM checkpoint.export_artifact_sha256
          OR ordered.value->>'lineMappingSha256' IS DISTINCT FROM checkpoint.line_mapping_sha256
          OR ordered.value->>'photoRightsStatement' IS DISTINCT FROM
             photo_verification.rights_statement
          OR ordered.value->>'exportRightsStatement' IS DISTINCT FROM
             export_verification.rights_statement
          OR (ordered.prior_local_ref IS NOT NULL
              AND ordered.prior_local_ref COLLATE "C" >=
                  (ordered.value->>'localRef') COLLATE "C")
     )
     OR EXISTS (
       SELECT 1
       FROM jsonb_array_elements(NEW.rockdev_evidence->'topos') AS topo(value)
       LEFT JOIN catalog.topo_media_checkpoints AS checkpoint
         ON checkpoint.import_receipt_id = NEW.id
        AND checkpoint.topo_local_ref = topo.value->>'localRef'
       WHERE checkpoint.id IS NULL
     )
     OR EXISTS (
       SELECT 1
       FROM catalog.topo_media_checkpoints AS checkpoint
       LEFT JOIN jsonb_array_elements(NEW.rockdev_evidence->'topos') AS topo(value)
         ON topo.value->>'localRef' = checkpoint.topo_local_ref
       WHERE checkpoint.import_receipt_id = NEW.id
         AND topo.value IS NULL
     )
     OR EXISTS (
       SELECT 1
       FROM catalog.topo_media_checkpoints AS checkpoint
       WHERE checkpoint.import_receipt_id = NEW.id
         AND (
           NOT EXISTS (
             SELECT 1
             FROM catalog.media_import_asset_verifications AS verification
             WHERE verification.checkpoint_id = checkpoint.id
               AND verification.import_receipt_id = NEW.id
               AND verification.media_role = 'ROCKDEV_PHOTO'
               AND verification.asset_id = checkpoint.photo_asset_id
               AND verification.recorded_at = NEW.imported_at
               AND verification.verified_at >= proposal.submitted_at
               AND verification.verified_at <= NEW.imported_at
           )
           OR NOT EXISTS (
             SELECT 1
             FROM catalog.media_import_asset_verifications AS verification
             WHERE verification.checkpoint_id = checkpoint.id
               AND verification.import_receipt_id = NEW.id
               AND verification.media_role = 'DRAWPILE_TOPO_PNG'
               AND verification.asset_id = checkpoint.export_asset_id
               AND verification.recorded_at = NEW.imported_at
               AND verification.verified_at >= proposal.submitted_at
               AND verification.verified_at <= NEW.imported_at
           )
         )
     ) THEN
    RAISE EXCEPTION 'catalog media import result is not checkpoint bound'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_import_result_binding';
  END IF;

  SELECT catalog.canonical_json_sha256(jsonb_build_object(
           'proposalId', NEW.proposal_id,
           'schemaVersion', 1,
           'idempotencyKey', NEW.idempotency_key,
           'topos', jsonb_agg(jsonb_build_object(
             'localRef', checkpoint.topo_local_ref,
             'photoRightsStatement', photo_verification.rights_statement,
             'exportRightsStatement', export_verification.rights_statement
           ) ORDER BY checkpoint.topo_local_ref COLLATE "C")
         ))
  INTO reconstructed_request_sha256
  FROM catalog.topo_media_checkpoints AS checkpoint
  JOIN catalog.media_import_asset_verifications AS photo_verification
    ON photo_verification.checkpoint_id = checkpoint.id
   AND photo_verification.media_role = 'ROCKDEV_PHOTO'
  JOIN catalog.media_import_asset_verifications AS export_verification
    ON export_verification.checkpoint_id = checkpoint.id
   AND export_verification.media_role = 'DRAWPILE_TOPO_PNG'
  WHERE checkpoint.import_receipt_id = NEW.id;
  IF reconstructed_request_sha256 IS DISTINCT FROM NEW.request_sha256 THEN
    RAISE EXCEPTION 'catalog media import request digest is not checkpoint/rights bound'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_import_request_binding';
  END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER catalog_media_import_receipt_valid
AFTER INSERT ON catalog.media_import_receipts
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_media_import_receipt();

CREATE FUNCTION catalog.topo_line_evidence_sha256(target_checkpoint_id uuid)
RETURNS text
LANGUAGE sql
STABLE
AS $$
  SELECT encode(
    digest(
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

CREATE FUNCTION catalog.validate_topo_media_checkpoint()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  receipt_evidence_sha256 text;
  provider_topo jsonb;
  proposal_topo jsonb;
BEGIN
  SELECT rockdev_evidence_sha256 INTO receipt_evidence_sha256
  FROM catalog.media_import_receipts
  WHERE id = NEW.import_receipt_id AND proposal_id = NEW.proposal_id;
  SELECT topo.value INTO provider_topo
  FROM catalog.media_import_receipts AS receipt,
       jsonb_array_elements(receipt.rockdev_evidence->'topos') AS topo(value)
  WHERE receipt.id = NEW.import_receipt_id
    AND topo.value->>'localRef' = NEW.topo_local_ref;
  SELECT change.value INTO proposal_topo
  FROM catalog.publication_proposals AS proposal,
       jsonb_array_elements(proposal.payload->'changes') AS change(value)
  WHERE proposal.id = NEW.proposal_id
    AND change.value->>'entityKind' = 'TOPO'
    AND change.value->>'localRef' = NEW.topo_local_ref;
  IF receipt_evidence_sha256 IS DISTINCT FROM NEW.rockdev_evidence_sha256 THEN
    RAISE EXCEPTION 'topo media checkpoint is not bound to its Rockdev evidence'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_topo_media_evidence_binding';
  END IF;
  IF provider_topo IS NULL
     OR provider_topo - ARRAY[
       'localRef', 'sourceSnapshotId', 'photoSource', 'exportSource',
       'lines', 'lineMappingSha256'
     ] <> '{}'::jsonb
     OR (SELECT count(*) FROM jsonb_object_keys(provider_topo)) <> 6
     OR provider_topo->>'sourceSnapshotId' IS DISTINCT FROM NEW.source_snapshot_id::text
     OR provider_topo #>> '{photoSource,protectedPhotoId}' IS DISTINCT FROM
        NEW.protected_photo_id::text
     OR provider_topo #>> '{photoSource,blobId}' IS DISTINCT FROM
        NEW.photo_source_blob_id::text
     OR provider_topo #>> '{photoSource,sha256}' IS DISTINCT FROM NEW.photo_blob_sha256
     OR provider_topo #>> '{photoSource,canonicalPixelSha256}' IS DISTINCT FROM
        NEW.background_pixel_sha256
     OR provider_topo #>> '{exportSource,drawingDocumentId}' IS DISTINCT FROM
        NEW.drawing_document_id::text
     OR provider_topo #>> '{exportSource,drawingExportBundleId}' IS DISTINCT FROM
        NEW.drawing_export_bundle_id::text
     OR provider_topo #>> '{exportSource,exportArtifactId}' IS DISTINCT FROM
        NEW.drawing_export_artifact_id::text
     OR provider_topo #>> '{exportSource,sha256}' IS DISTINCT FROM
        NEW.export_artifact_sha256
     OR provider_topo #>> '{exportSource,exportBundleSha256}' IS DISTINCT FROM
        NEW.export_bundle_sha256
     OR provider_topo #>> '{exportSource,exportManifestSha256}' IS DISTINCT FROM
        NEW.export_manifest_sha256
     OR provider_topo->>'lineMappingSha256' IS DISTINCT FROM NEW.line_mapping_sha256
     OR provider_topo #>> '{exportSource,lineMappingSha256}' IS DISTINCT FROM
        NEW.line_mapping_sha256
     OR jsonb_typeof(provider_topo->'lines') IS DISTINCT FROM 'array'
     OR jsonb_array_length(provider_topo->'lines') NOT BETWEEN 1 AND 250
     OR jsonb_array_length(provider_topo->'lines') <>
        (SELECT count(*) FROM catalog.topo_line_evidence WHERE checkpoint_id = NEW.id)
     OR EXISTS (
       SELECT 1
       FROM jsonb_array_elements(provider_topo->'lines') AS provider_line(value)
       LEFT JOIN catalog.topo_line_evidence AS line
         ON line.checkpoint_id = NEW.id
        AND line.rockdev_line_id::text = provider_line.value->>'rockdevLineId'
       WHERE provider_line.value - ARRAY[
           'rockdevLineId', 'semanticLayerId', 'drawpileLayerId',
           'problem', 'label', 'sortOrder'
         ] <> '{}'::jsonb
          OR (SELECT count(*) FROM jsonb_object_keys(provider_line.value)) <> 6
          OR line.rockdev_line_id IS NULL
          OR provider_line.value->>'rockdevLineId' IS DISTINCT FROM
             line.rockdev_line_id::text
          OR provider_line.value->>'semanticLayerId' IS DISTINCT FROM
             line.semantic_layer_id
          OR jsonb_typeof(provider_line.value->'drawpileLayerId') IS DISTINCT FROM 'number'
          OR provider_line.value->>'drawpileLayerId' IS DISTINCT FROM
             line.drawpile_layer_id::text
          OR provider_line.value->>'label' IS DISTINCT FROM line.label
          OR jsonb_typeof(provider_line.value->'sortOrder') IS DISTINCT FROM 'number'
          OR provider_line.value->>'sortOrder' IS DISTINCT FROM line.sort_order::text
          OR jsonb_typeof(provider_line.value->'problem') IS DISTINCT FROM 'object'
          OR provider_line.value #>> '{problem,kind}' IS DISTINCT FROM
             line.problem_reference_kind
          OR (
            line.problem_reference_kind = 'SOURCE'
            AND (
              provider_line.value->'problem' - ARRAY['kind', 'localRef'] <> '{}'::jsonb
              OR (SELECT count(*)
                  FROM jsonb_object_keys(provider_line.value->'problem')) <> 2
              OR provider_line.value #>> '{problem,localRef}' IS DISTINCT FROM
                 line.problem_source_local_ref
            )
          )
          OR (
            line.problem_reference_kind = 'CATALOG'
            AND (
              provider_line.value->'problem' - ARRAY['kind', 'catalogEntityId'] <> '{}'::jsonb
              OR (SELECT count(*)
                  FROM jsonb_object_keys(provider_line.value->'problem')) <> 2
              OR provider_line.value #>> '{problem,catalogEntityId}' IS DISTINCT FROM
                 line.problem_catalog_entity_id::text
            )
          )
     ) THEN
    RAISE EXCEPTION 'topo media checkpoint is not bound to exact Rockdev evidence'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_topo_media_provider_binding';
  END IF;
  IF proposal_topo IS NULL
     OR proposal_topo->>'photoBlobSha256' IS DISTINCT FROM NEW.photo_blob_sha256
     OR proposal_topo->>'backgroundPixelSha256' IS DISTINCT FROM
        NEW.background_pixel_sha256
     OR proposal_topo->>'exportBundleSha256' IS DISTINCT FROM NEW.export_bundle_sha256
     OR proposal_topo->>'drawingDocumentId' IS DISTINCT FROM NEW.drawing_document_id::text
     OR proposal_topo->>'drawingExportBundleId' IS DISTINCT FROM
        NEW.drawing_export_bundle_id::text
     OR jsonb_typeof(proposal_topo->'lines') IS DISTINCT FROM 'array'
     OR jsonb_array_length(proposal_topo->'lines') < 1
     OR jsonb_array_length(proposal_topo->'lines') <>
        (SELECT count(*) FROM catalog.topo_line_evidence WHERE checkpoint_id = NEW.id)
     OR EXISTS (
       SELECT 1
       FROM jsonb_array_elements(proposal_topo->'lines')
         WITH ORDINALITY AS proposed(value, ordinal)
       LEFT JOIN catalog.topo_line_evidence AS line
         ON line.checkpoint_id = NEW.id
        AND line.sort_order = proposed.ordinal - 1
       WHERE line.rockdev_line_id IS NULL
          OR proposed.value->>'layerId' IS DISTINCT FROM line.semantic_layer_id
          OR proposed.value->>'label' IS DISTINCT FROM line.label
          OR proposed.value #>> '{problem,kind}' IS DISTINCT FROM
             line.problem_reference_kind
          OR (
            line.problem_reference_kind = 'SOURCE'
            AND proposed.value #>> '{problem,localRef}' IS DISTINCT FROM
                line.problem_source_local_ref
          )
          OR (
            line.problem_reference_kind = 'CATALOG'
            AND proposed.value #>> '{problem,catalogEntityId}' IS DISTINCT FROM
                line.problem_catalog_entity_id::text
          )
     ) THEN
    RAISE EXCEPTION 'topo media checkpoint is not bound to its proposal change'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_topo_media_proposal_binding';
  END IF;
  IF NEW.line_mapping_sha256 IS DISTINCT FROM catalog.topo_line_evidence_sha256(NEW.id) THEN
    RAISE EXCEPTION 'topo media line evidence digest is invalid'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_topo_media_line_digest';
  END IF;
  IF (SELECT count(*) FROM catalog.media_import_asset_verifications WHERE checkpoint_id = NEW.id) <> 2
     OR NOT EXISTS (
       SELECT 1 FROM catalog.media_import_asset_verifications
       WHERE checkpoint_id = NEW.id AND media_role = 'ROCKDEV_PHOTO'
         AND asset_id = NEW.photo_asset_id
     )
     OR NOT EXISTS (
       SELECT 1 FROM catalog.media_import_asset_verifications
       WHERE checkpoint_id = NEW.id AND media_role = 'DRAWPILE_TOPO_PNG'
         AND asset_id = NEW.export_asset_id
     ) THEN
    RAISE EXCEPTION 'topo media checkpoint requires exact photo and export receipts'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_topo_media_asset_receipts';
  END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER catalog_topo_media_checkpoint_valid
AFTER INSERT ON catalog.topo_media_checkpoints
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_topo_media_checkpoint();

ALTER TABLE catalog.topos
ADD CONSTRAINT catalog_topo_media_checkpoint_unique UNIQUE (media_checkpoint_id),
ADD CONSTRAINT catalog_topo_media_checkpoint_fk
FOREIGN KEY (media_checkpoint_id)
REFERENCES catalog.topo_media_checkpoints(id) ON DELETE RESTRICT;

CREATE FUNCTION catalog.validate_published_topo_media_checkpoint()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  checkpoint catalog.topo_media_checkpoints%ROWTYPE;
  target_topo catalog.topos%ROWTYPE;
  target_entity_id uuid;
  target_entity_ids uuid[];
BEGIN
  IF TG_TABLE_NAME = 'topos' THEN
    target_entity_ids := ARRAY[CASE WHEN TG_OP = 'DELETE' THEN OLD.entity_id ELSE NEW.entity_id END];
  ELSIF TG_TABLE_NAME = 'entities' THEN
    target_entity_ids := ARRAY[NEW.id];
  ELSIF TG_TABLE_NAME = 'entity_versions' THEN
    target_entity_ids := ARRAY[NEW.entity_id];
  ELSIF TG_OP = 'UPDATE' AND OLD.topo_entity_id <> NEW.topo_entity_id THEN
    target_entity_ids := ARRAY[OLD.topo_entity_id, NEW.topo_entity_id];
  ELSE
    target_entity_ids := ARRAY[
      CASE WHEN TG_OP = 'DELETE' THEN OLD.topo_entity_id ELSE NEW.topo_entity_id END
    ];
  END IF;
  FOREACH target_entity_id IN ARRAY target_entity_ids LOOP
    target_topo := NULL;
    checkpoint := NULL;
    SELECT * INTO target_topo FROM catalog.topos WHERE entity_id = target_entity_id;
    IF target_topo.entity_id IS NULL THEN CONTINUE; END IF;
    SELECT * INTO checkpoint
    FROM catalog.topo_media_checkpoints
    WHERE id = target_topo.media_checkpoint_id;
    IF checkpoint.id IS NULL
       OR checkpoint.photo_asset_id <> target_topo.photo_asset_id
       OR checkpoint.export_asset_id <> target_topo.export_asset_id
       OR checkpoint.background_pixel_sha256 <> target_topo.background_sha256
       OR checkpoint.drawing_document_id <> target_topo.drawing_document_id
       OR NOT EXISTS (
         SELECT 1
         FROM catalog.proposal_entity_links AS topo_link
         WHERE topo_link.proposal_id = checkpoint.proposal_id
           AND topo_link.source_entity_ref = checkpoint.topo_local_ref
           AND topo_link.entity_id = target_topo.entity_id
       )
       OR NOT EXISTS (
         SELECT 1
         FROM catalog.entities AS entity
         JOIN catalog.entity_versions AS version
           ON version.entity_id = entity.id
          AND version.version = entity.current_version
         WHERE entity.id = target_topo.entity_id
           AND version.proposal_id = checkpoint.proposal_id
       )
       OR (SELECT count(*) FROM catalog.topo_lines WHERE topo_entity_id = target_topo.entity_id)
          <> (SELECT count(*) FROM catalog.topo_line_evidence WHERE checkpoint_id = checkpoint.id)
       OR EXISTS (
         SELECT 1
         FROM catalog.topo_line_evidence AS evidence
         LEFT JOIN catalog.topo_lines AS line
           ON line.topo_entity_id = target_topo.entity_id
          AND line.layer_id = evidence.semantic_layer_id
          AND line.label = evidence.label
          AND line.sort_order = evidence.sort_order
         WHERE evidence.checkpoint_id = checkpoint.id
           AND (
             line.topo_entity_id IS NULL
             OR (
               evidence.problem_reference_kind = 'CATALOG'
               AND line.problem_entity_id <> evidence.problem_catalog_entity_id
             )
             OR (
               evidence.problem_reference_kind = 'SOURCE'
               AND NOT EXISTS (
                 SELECT 1 FROM catalog.proposal_entity_links AS link
                 WHERE link.proposal_id = checkpoint.proposal_id
                   AND link.source_entity_ref = evidence.problem_source_local_ref
                   AND link.entity_id = line.problem_entity_id
               )
             )
           )
       ) THEN
      RAISE EXCEPTION 'published topo is not bound to exact catalog media evidence'
        USING ERRCODE = '23514', CONSTRAINT = 'catalog_published_topo_media_checkpoint';
    END IF;
  END LOOP;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER catalog_published_topo_media_checkpoint_valid
AFTER INSERT OR UPDATE OR DELETE ON catalog.topos
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_published_topo_media_checkpoint();
CREATE CONSTRAINT TRIGGER catalog_topo_line_media_checkpoint_valid
AFTER INSERT OR UPDATE OR DELETE ON catalog.topo_lines
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_published_topo_media_checkpoint();
CREATE CONSTRAINT TRIGGER catalog_entity_topo_media_checkpoint_valid
AFTER INSERT OR UPDATE OF current_version ON catalog.entities
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_published_topo_media_checkpoint();
CREATE CONSTRAINT TRIGGER catalog_entity_version_topo_media_checkpoint_valid
AFTER INSERT ON catalog.entity_versions
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_published_topo_media_checkpoint();

CREATE FUNCTION catalog.validate_topo_line_evidence_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  target_checkpoint_id uuid;
  expected_sha256 text;
BEGIN
  target_checkpoint_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.checkpoint_id ELSE NEW.checkpoint_id END;
  SELECT line_mapping_sha256 INTO expected_sha256
  FROM catalog.topo_media_checkpoints
  WHERE id = target_checkpoint_id;
  IF expected_sha256 IS NULL
     OR expected_sha256 <> catalog.topo_line_evidence_sha256(target_checkpoint_id) THEN
    RAISE EXCEPTION 'sealed topo line evidence cannot change its mapping digest'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_topo_line_evidence_sealed';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER catalog_topo_line_evidence_sealed
AFTER INSERT OR UPDATE OR DELETE ON catalog.topo_line_evidence
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_topo_line_evidence_change();

CREATE FUNCTION catalog.validate_imported_media_asset_is_checkpointed()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM catalog.topo_media_checkpoints AS checkpoint
    WHERE checkpoint.photo_asset_id = NEW.id
       OR checkpoint.export_asset_id = NEW.id
  )
  OR NOT EXISTS (
    SELECT 1
    FROM catalog.media_import_asset_verifications AS verification
    JOIN catalog.media_import_receipts AS receipt
      ON receipt.id = verification.import_receipt_id
    WHERE verification.asset_id = NEW.id
      AND verification.recorded_at = NEW.created_at
      AND receipt.imported_at = NEW.created_at
      AND receipt.imported_by = NEW.created_by
  ) THEN
    RAISE EXCEPTION 'catalog media asset requires immutable copy evidence'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_media_asset_checkpoint_required';
  END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER catalog_media_asset_checkpoint_required
AFTER INSERT ON catalog.media_assets
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_imported_media_asset_is_checkpointed();

CREATE TRIGGER catalog_media_import_receipt_immutable
BEFORE UPDATE OR DELETE ON catalog.media_import_receipts
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_topo_media_checkpoint_immutable
BEFORE UPDATE OR DELETE ON catalog.topo_media_checkpoints
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_topo_line_evidence_immutable
BEFORE UPDATE OR DELETE ON catalog.topo_line_evidence
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_media_import_asset_verification_immutable
BEFORE UPDATE OR DELETE ON catalog.media_import_asset_verifications
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_media_import_receipt_reject_truncate
BEFORE TRUNCATE ON catalog.media_import_receipts
FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_topo_media_checkpoint_reject_truncate
BEFORE TRUNCATE ON catalog.topo_media_checkpoints
FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_topo_line_evidence_reject_truncate
BEFORE TRUNCATE ON catalog.topo_line_evidence
FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_media_import_asset_verification_reject_truncate
BEFORE TRUNCATE ON catalog.media_import_asset_verifications
FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
