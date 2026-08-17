BEGIN;

-- This is a pre-production boundary replacement, not a compatibility path.
-- Existing direct upload or drawing rows require an explicit operator export
-- and replay so their immutable request and locked-background evidence is not
-- guessed by the migration.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM rockdev.photo_upload_intents)
     OR EXISTS (SELECT 1 FROM rockdev.drawing_documents) THEN
    RAISE EXCEPTION
      '018_rockdev_media_and_topo_lifecycle requires empty pre-production upload and drawing ledgers; explicit replay is required';
  END IF;
END;
$$;

INSERT INTO iam.permissions (key, description)
VALUES ('rockdev.boulder.add', 'Add boulders to non-busted Rockdev locations')
ON CONFLICT (key) DO NOTHING;

INSERT INTO iam.role_permissions (role_id, permission_key)
SELECT role_row.id, 'rockdev.boulder.add'
FROM iam.roles AS role_row
WHERE role_row.application_key = 'rockdev'
  AND role_row.key IN ('contributor', 'curator', 'admin')
ON CONFLICT DO NOTHING;

CREATE TYPE rockdev.boulder_source_kind AS ENUM ('MERGIN', 'DIRECT');
CREATE TYPE rockdev.boulder_action_kind AS ENUM ('BOULDER_CREATED');

ALTER TABLE rockdev.boulders
  ADD COLUMN source_kind rockdev.boulder_source_kind NOT NULL DEFAULT 'MERGIN';
ALTER TABLE rockdev.boulders
  ALTER COLUMN source_kind DROP DEFAULT,
  ALTER COLUMN source_project_id DROP NOT NULL,
  ALTER COLUMN source_feature_id DROP NOT NULL,
  ALTER COLUMN current_source_version DROP NOT NULL,
  ADD CONSTRAINT rockdev_boulder_source_shape CHECK (
    (
      source_kind = 'MERGIN'
      AND source_project_id IS NOT NULL
      AND source_feature_id IS NOT NULL
      AND current_source_version IS NOT NULL
    )
    OR
    (
      source_kind = 'DIRECT'
      AND source_project_id IS NULL
      AND source_feature_id IS NULL
      AND current_source_version IS NULL
    )
  );

CREATE TABLE rockdev.boulder_actions (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  action_kind rockdev.boulder_action_kind NOT NULL,
  target_boulder_id uuid NOT NULL REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  target_site_id uuid NOT NULL REFERENCES rockdev.development_sites(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  response_snapshot jsonb NOT NULL CHECK (jsonb_typeof(response_snapshot) = 'object'),
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (actor_user_id, mutation_id)
);

CREATE TRIGGER rockdev_boulder_action_immutable
BEFORE UPDATE OR DELETE ON rockdev.boulder_actions
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TRIGGER rockdev_boulder_action_reject_truncate
BEFORE TRUNCATE ON rockdev.boulder_actions
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

ALTER TABLE rockdev.photo_upload_intents
  ADD COLUMN mutation_id uuid NOT NULL,
  ADD COLUMN request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  ADD CONSTRAINT rockdev_upload_intent_actor_mutation_unique
    UNIQUE (uploader_user_id, mutation_id);

CREATE OR REPLACE FUNCTION rockdev.prevent_upload_intent_identity_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.boulder_id <> OLD.boulder_id
     OR NEW.uploader_user_id <> OLD.uploader_user_id
     OR NEW.mutation_id <> OLD.mutation_id
     OR NEW.request_sha256 <> OLD.request_sha256
     OR NEW.original_file_name <> OLD.original_file_name
     OR NEW.staged_object_key <> OLD.staged_object_key
     OR NEW.expected_sha256 <> OLD.expected_sha256
     OR NEW.expected_byte_size <> OLD.expected_byte_size
     OR NEW.expected_mime_type <> OLD.expected_mime_type
     OR NEW.expected_width <> OLD.expected_width
     OR NEW.expected_height <> OLD.expected_height
     OR NEW.captured_at <> OLD.captured_at
     OR NEW.created_at <> OLD.created_at
     OR NEW.expires_at <> OLD.expires_at THEN
    RAISE EXCEPTION 'photo upload intent identity cannot be changed';
  END IF;
  IF OLD.state <> 'PENDING' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'terminal photo upload intent cannot be changed';
  END IF;
  IF OLD.state = 'PENDING' AND NEW.state NOT IN ('PENDING', 'COMPLETED', 'CANCELLED', 'EXPIRED') THEN
    RAISE EXCEPTION 'invalid photo upload intent transition';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_upload_intent_identity_immutable
BEFORE UPDATE ON rockdev.photo_upload_intents
FOR EACH ROW EXECUTE FUNCTION rockdev.prevent_upload_intent_identity_mutation();

CREATE OR REPLACE FUNCTION rockdev.reject_boulder_work_on_busted_site()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM rockdev.development_sites AS site
    WHERE site.id = NEW.site_id
      AND (site.current_state = 'BUSTED' OR site.archived_at IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'unavailable site cannot accept new boulders';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.reject_media_work_on_busted_site()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM rockdev.boulders AS boulder
    JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
    WHERE boulder.id = NEW.boulder_id
      AND (
        site.current_state = 'BUSTED'
        OR site.archived_at IS NOT NULL
        OR boulder.archived_at IS NOT NULL
      )
  ) THEN
    RAISE EXCEPTION 'unavailable site or boulder cannot accept new photos';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.reject_unavailable_topo_work()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  target_photo_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'drawing_documents' THEN
    target_photo_id := NEW.photo_id;
  ELSE
    SELECT document.photo_id INTO target_photo_id
    FROM rockdev.drawing_documents AS document
    WHERE document.id = NEW.drawing_document_id;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.protected_photos AS photo
    JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
    JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
    WHERE photo.id = target_photo_id
      AND photo.deleted_at IS NULL
      AND photo.freeze_state = 'FROZEN'
      AND blob.purged_at IS NULL
      AND boulder.archived_at IS NULL
      AND site.archived_at IS NULL
      AND site.current_state <> 'BUSTED'
  ) THEN
    RAISE EXCEPTION 'unavailable photo cannot accept topo work';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_drawing_insert_requires_available_photo
BEFORE INSERT ON rockdev.drawing_documents
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_unavailable_topo_work();

CREATE TRIGGER rockdev_line_insert_requires_available_photo
BEFORE INSERT ON rockdev.topo_lines
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_unavailable_topo_work();

ALTER TABLE rockdev.drawing_documents
  ADD CONSTRAINT rockdev_drawing_locked_background_contract CHECK (
    bootstrap_contract @> '{
      "schemaVersion": 2,
      "photoLayer": {
        "role": "PHOTO",
        "position": "BOTTOM",
        "writePolicy": "OPERATOR_ONLY",
        "locked": true
      },
      "routeLayerPolicy": "AUTHENTICATED_ROUTE_BRUSH_ONLY",
      "annotationPolicy": "REJECT_AT_EXPORT",
      "putImagePolicy": "OPERATOR_ONLY"
    }'::jsonb
  );

ALTER TABLE rockdev.topo_lines
  ADD COLUMN mutation_id uuid NOT NULL,
  ADD COLUMN request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  ADD CONSTRAINT rockdev_topo_line_actor_mutation_unique
    UNIQUE (created_by, mutation_id);

CREATE OR REPLACE FUNCTION rockdev.prevent_topo_line_identity_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.drawing_document_id <> OLD.drawing_document_id
     OR NEW.stable_code <> OLD.stable_code
     OR NEW.semantic_layer_id <> OLD.semantic_layer_id
     OR NEW.mutation_id <> OLD.mutation_id
     OR NEW.request_sha256 <> OLD.request_sha256
     OR NEW.brush_policy <> OLD.brush_policy
     OR NEW.created_by <> OLD.created_by
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'topo line semantic identity cannot be changed';
  END IF;
  IF OLD.drawpile_layer_id IS NOT NULL
     AND NEW.drawpile_layer_id IS DISTINCT FROM OLD.drawpile_layer_id THEN
    RAISE EXCEPTION 'Drawpile route layer ID can only be assigned once';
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
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.photo_submissions AS submission
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
    WHERE submission.id = photo.submission_id
      AND boulder.archived_at IS NULL
      AND site.archived_at IS NULL
      AND site.current_state <> 'BUSTED'
  ) THEN
    RAISE EXCEPTION 'unavailable site or boulder cannot start a topo';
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
    'topomare-topo-v2 document=%s photo=%s backgroundPixelSha256=%s resetThreshold=0 lockedBackground=true',
    document_id,
    target_photo_id,
    photo.canonical_pixel_sha256
  );
  expected_admin_description_sha256 := encode(
    digest(convert_to(expected_admin_description, 'UTF8'), 'sha256'),
    'hex'
  );
  bootstrap_contract := jsonb_build_object(
    'schemaVersion', 2,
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
      'writePolicy', 'OPERATOR_ONLY',
      'locked', true
    ),
    'routeLayerPolicy', 'AUTHENTICATED_ROUTE_BRUSH_ONLY',
    'annotationPolicy', 'REJECT_AT_EXPORT',
    'putImagePolicy', 'OPERATOR_ONLY'
  );
  bootstrap_contract_sha256 := encode(
    digest(convert_to(bootstrap_contract::text, 'UTF8'), 'sha256'),
    'hex'
  );

  -- This update and the one-per-photo document insert share one transaction.
  -- A provisioning or trigger failure therefore cannot leave an orphan freeze.
  UPDATE rockdev.protected_photos
  SET frozen_at = COALESCE(frozen_at, clock_timestamp()),
      freeze_state = 'FROZEN'
  WHERE id = target_photo_id;

  INSERT INTO rockdev.drawing_documents (
    id, photo_id, session_alias, background_blob_id,
    background_pixel_sha256, provisioning_idempotency_key,
    bootstrap_contract, bootstrap_contract_sha256,
    expected_admin_description, expected_admin_description_sha256,
    started_by
  ) VALUES (
    document_id, target_photo_id, session_alias, blob.id,
    expected_background_pixel_sha256,
    'drawpile-provision:' || document_id::text,
    bootstrap_contract, bootstrap_contract_sha256,
    expected_admin_description, expected_admin_description_sha256,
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
