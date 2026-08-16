BEGIN;

-- Drawpile's TRUSTED flag is journaled into persistent session history and
-- therefore cannot follow IAM revocation. The public authoring contract uses
-- ordinary authenticated route layers instead. This release has never been
-- published; fail closed rather than rewriting any pre-production drawing
-- records that may have been provisioned under the rejected policy.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM rockdev.drawing_documents)
     OR EXISTS (SELECT 1 FROM rockdev.topo_lines)
     OR EXISTS (SELECT 1 FROM rockdev.drawing_export_bundles)
     OR EXISTS (
       SELECT 1
       FROM rockdev.adapter_command_executions
       WHERE command_topic LIKE 'drawpile.%'
     ) THEN
    RAISE EXCEPTION
      'Drawpile authenticated-layer migration requires an unused pre-production drawing ledger';
  END IF;
END;
$$;

ALTER TABLE rockdev.topo_lines
  DROP CONSTRAINT topo_lines_brush_policy_check,
  ALTER COLUMN brush_policy SET DEFAULT 'AUTHENTICATED_ROUTE_BRUSH_ONLY',
  ADD CONSTRAINT topo_lines_brush_policy_check
    CHECK (brush_policy = 'AUTHENTICATED_ROUTE_BRUSH_ONLY');

CREATE OR REPLACE FUNCTION rockdev.validate_export_line_mapping()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.drawing_export_bundles AS bundle
    JOIN rockdev.topo_lines AS line
      ON line.drawing_document_id = bundle.drawing_document_id
    WHERE bundle.id = NEW.bundle_id
      AND line.id = NEW.line_id
      AND line.state = 'ACTIVE'
      AND line.semantic_layer_id = NEW.semantic_layer_id
      AND line.drawpile_layer_id = NEW.drawpile_layer_id
      AND line.brush_policy = 'AUTHENTICATED_ROUTE_BRUSH_ONLY'
  ) THEN
    RAISE EXCEPTION 'export line mapping does not match an active registered route layer';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.start_topo(
  target_photo_id uuid,
  actor_user_id uuid,
  expected_background_pixel_sha256 text
)
RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
  photo rockdev.protected_photos%ROWTYPE;
  blob rockdev.media_blobs%ROWTYPE;
  site_state rockdev.site_state;
  document_id uuid;
  bootstrap_contract jsonb;
  bootstrap_contract_sha256 text;
  expected_admin_description text;
  expected_admin_description_sha256 text;
BEGIN
  IF expected_background_pixel_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid background pixel SHA-256';
  END IF;

  SELECT * INTO photo
  FROM rockdev.protected_photos
  WHERE id = target_photo_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'protected photo not found';
  END IF;

  SELECT * INTO blob
  FROM rockdev.media_blobs
  WHERE id = photo.blob_id;
  IF photo.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'deleted photo cannot start a topo';
  END IF;
  IF blob.purged_at IS NOT NULL THEN
    RAISE EXCEPTION 'purged photo cannot start a topo';
  END IF;
  IF photo.canonical_pixel_sha256 <> expected_background_pixel_sha256 THEN
    RAISE EXCEPTION 'background pixel SHA-256 does not match protected photo';
  END IF;

  SELECT site.current_state INTO site_state
  FROM rockdev.photo_submissions AS submission
  JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
  JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
  WHERE submission.id = photo.submission_id;

  IF site_state = 'BUSTED' THEN
    RAISE EXCEPTION 'busted site cannot start a topo';
  END IF;

  SELECT id INTO document_id
  FROM rockdev.drawing_documents
  WHERE photo_id = target_photo_id;

  IF document_id IS NOT NULL THEN
    RETURN document_id;
  END IF;

  document_id := gen_random_uuid();
  expected_admin_description := format(
    'topomare-topo-v1 document=%s photo=%s backgroundPixelSha256=%s resetThreshold=0',
    document_id,
    target_photo_id,
    photo.canonical_pixel_sha256
  );
  expected_admin_description_sha256 := encode(
    digest(convert_to(expected_admin_description, 'UTF8'), 'sha256'),
    'hex'
  );
  bootstrap_contract := jsonb_build_object(
    'schemaVersion', 1,
    'drawingDocumentId', document_id,
    'photoId', target_photo_id,
    'backgroundBlobId', blob.id,
    'backgroundBlobSha256', blob.sha256,
    'backgroundPixelSha256', photo.canonical_pixel_sha256,
    'sessionAlias', 'photo-' || target_photo_id::text,
    'adminDescription', expected_admin_description,
    'adminDescriptionSha256', expected_admin_description_sha256,
    'resetThreshold', 0,
    'photoLayer', jsonb_build_object(
      'role', 'PHOTO',
      'position', 'BOTTOM',
      'writePolicy', 'OPERATOR_ONLY'
    ),
    'routeLayerPolicy', 'AUTHENTICATED_ROUTE_BRUSH_ONLY',
    'annotationPolicy', 'REJECT_AT_EXPORT',
    'putImagePolicy', 'OPERATOR_ONLY'
  );
  bootstrap_contract_sha256 := encode(
    digest(convert_to(bootstrap_contract::text, 'UTF8'), 'sha256'),
    'hex'
  );
  UPDATE rockdev.protected_photos
  SET frozen_at = COALESCE(frozen_at, clock_timestamp()),
      freeze_state = 'FROZEN'
  WHERE id = target_photo_id;

  INSERT INTO rockdev.drawing_documents (
    id,
    photo_id,
    session_alias,
    background_blob_id,
    background_pixel_sha256,
    provisioning_idempotency_key,
    bootstrap_contract,
    bootstrap_contract_sha256,
    expected_admin_description,
    expected_admin_description_sha256,
    started_by
  ) VALUES (
    document_id,
    target_photo_id,
    'photo-' || target_photo_id::text,
    blob.id,
    expected_background_pixel_sha256,
    'drawpile-provision:' || document_id::text,
    bootstrap_contract,
    bootstrap_contract_sha256,
    expected_admin_description,
    expected_admin_description_sha256,
    actor_user_id
  );

  INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
  VALUES (
    'drawpile.document.provision',
    document_id,
    jsonb_build_object(
      'drawingDocumentId', document_id,
      'photoId', target_photo_id,
      'backgroundBlobId', blob.id,
      'backgroundBlobSha256', blob.sha256,
      'backgroundPixelSha256', photo.canonical_pixel_sha256,
      'idempotencyKey', 'drawpile-provision:' || document_id::text,
      'bootstrapContract', bootstrap_contract,
      'bootstrapContractSha256', bootstrap_contract_sha256
    )
  );

  RETURN document_id;
END;
$$;

COMMIT;
