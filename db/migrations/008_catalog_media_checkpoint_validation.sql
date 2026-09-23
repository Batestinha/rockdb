-- Correct JSON extraction/subtraction precedence in the existing checkpoint
-- validator. The extraction must finish before removing allowed keys; otherwise
-- PostgreSQL tries to parse the bare word "problem" as JSON. No evidence or
-- applied migration is changed, and every binding check remains enforced.
CREATE OR REPLACE FUNCTION catalog.validate_topo_media_checkpoint()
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
              (provider_line.value->'problem') - ARRAY['kind', 'localRef'] <> '{}'::jsonb
              OR (SELECT count(*)
                  FROM jsonb_object_keys(provider_line.value->'problem')) <> 2
              OR provider_line.value #>> '{problem,localRef}' IS DISTINCT FROM
                 line.problem_source_local_ref
            )
          )
          OR (
            line.problem_reference_kind = 'CATALOG'
            AND (
              (provider_line.value->'problem') - ARRAY['kind', 'catalogEntityId'] <> '{}'::jsonb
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
