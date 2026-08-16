BEGIN;

-- The rejected photo-UUID alias is 42 characters, while Drawpile 2.3.0
-- accepts aliases of at most 32 and creates lowercase 26-character ULIDs.
-- This pre-production contract has never been published; refuse to disguise
-- an incompatible provisioned session as migrated state.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM rockdev.drawing_documents)
     OR EXISTS (SELECT 1 FROM rockdev.drawing_export_jobs)
     OR EXISTS (SELECT 1 FROM rockdev.drawing_export_bundles)
     OR EXISTS (SELECT 1 FROM rockdev.drawing_controlled_resets) THEN
    RAISE EXCEPTION
      'Drawpile native-session identifier migration requires an unused pre-production drawing ledger';
  END IF;
END;
$$;

CREATE SEQUENCE rockdev.drawpile_session_alias_sequence AS bigint
  START WITH 1
  INCREMENT BY 1
  NO CYCLE;

ALTER TABLE rockdev.drawing_documents
  DROP CONSTRAINT drawing_documents_session_alias_check,
  ADD CONSTRAINT drawing_documents_session_alias_check
    CHECK (session_alias ~ '^topo-[0-9a-f]{19}$'),
  DROP CONSTRAINT drawing_documents_drawpile_session_ulid_check,
  ADD CONSTRAINT drawing_documents_drawpile_session_ulid_check
    CHECK (drawpile_session_ulid ~ '^[0-7][0-9a-hjkmnp-tv-z]{25}$'),
  DROP CONSTRAINT drawing_documents_frozen_cut_session_ulid_check,
  ADD CONSTRAINT drawing_documents_frozen_cut_session_ulid_check
    CHECK (frozen_cut_session_ulid ~ '^[0-7][0-9a-hjkmnp-tv-z]{25}$');

ALTER TABLE rockdev.drawing_export_jobs
  DROP CONSTRAINT drawing_export_jobs_adapter_cut_session_ulid_check,
  ADD CONSTRAINT drawing_export_jobs_adapter_cut_session_ulid_check
    CHECK (adapter_cut_session_ulid ~ '^[0-7][0-9a-hjkmnp-tv-z]{25}$');

ALTER TABLE rockdev.drawing_export_bundles
  DROP CONSTRAINT drawing_export_bundles_cut_session_ulid_check,
  ADD CONSTRAINT drawing_export_bundles_cut_session_ulid_check
    CHECK (cut_session_ulid ~ '^[0-7][0-9a-hjkmnp-tv-z]{25}$');

ALTER TABLE rockdev.drawing_controlled_resets
  DROP CONSTRAINT drawing_controlled_resets_predecessor_session_ulid_check,
  ADD CONSTRAINT drawing_controlled_resets_predecessor_session_ulid_check
    CHECK (predecessor_session_ulid ~ '^[0-7][0-9a-hjkmnp-tv-z]{25}$'),
  DROP CONSTRAINT drawing_controlled_resets_successor_session_ulid_check,
  ADD CONSTRAINT drawing_controlled_resets_successor_session_ulid_check
    CHECK (successor_session_ulid ~ '^[0-7][0-9a-hjkmnp-tv-z]{25}$');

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
  session_alias text;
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
  session_alias := 'topo-' || lpad(
    to_hex(nextval('rockdev.drawpile_session_alias_sequence')),
    19,
    '0'
  );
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
    'sessionAlias', session_alias,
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
    session_alias,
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
