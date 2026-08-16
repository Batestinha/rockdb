CREATE TYPE rockdev.site_state AS ENUM (
  'POTENTIAL_UNVISITED',
  'SCOUTED',
  'BUSTED',
  'DEVELOPMENT_STARTED',
  'DEVELOPMENT_ADVANCED'
);
CREATE TYPE rockdev.promotion_state AS ENUM (
  'NOT_READY',
  'READY_FOR_REVIEW',
  'SUBMITTED',
  'CHANGES_REQUESTED',
  'PUBLISHED'
);
CREATE TYPE rockdev.drawing_state AS ENUM (
  'PENDING_PROVISION',
  'ACTIVE',
  'ARCHIVED',
  'FAILED'
);

CREATE TABLE rockdev.mergin_account_projections (
  user_id uuid PRIMARY KEY REFERENCES iam.users(id) ON DELETE RESTRICT,
  mergin_username text NOT NULL UNIQUE CHECK (length(mergin_username) BETWEEN 1 AND 255),
  credential_secret_ref text NOT NULL CHECK (length(credential_secret_ref) BETWEEN 1 AND 1_000),
  active boolean NOT NULL DEFAULT true,
  provisioned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  CHECK ((active AND revoked_at IS NULL) OR (NOT active AND revoked_at IS NOT NULL))
);

CREATE TABLE rockdev.intake_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id text NOT NULL CHECK (length(project_id) BETWEEN 1 AND 255),
  project_version bigint NOT NULL CHECK (project_version >= 0),
  changeset_sha256 text NOT NULL CHECK (changeset_sha256 ~ '^[a-f0-9]{64}$'),
  mergin_author text NOT NULL CHECK (length(mergin_author) BETWEEN 1 AND 255),
  actor_user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  payload jsonb NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (project_id, project_version),
  UNIQUE (project_id, changeset_sha256)
);

CREATE TABLE rockdev.quarantined_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id text NOT NULL,
  project_version bigint NOT NULL CHECK (project_version >= 0),
  source_entity_ref text,
  payload jsonb NOT NULL,
  reason_code text NOT NULL CHECK (reason_code ~ '^[a-z0-9][a-z0-9._-]*$'),
  reason_detail text NOT NULL,
  quarantined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  resolution text,
  CHECK ((resolved_at IS NULL) = (resolved_by IS NULL))
);

CREATE TABLE rockdev.areas (
  id uuid PRIMARY KEY,
  parent_id uuid REFERENCES rockdev.areas(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 240),
  source_feature_id uuid NOT NULL UNIQUE,
  current_source_version bigint NOT NULL CHECK (current_source_version >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE TRIGGER rockdev_areas_touch_updated_at
BEFORE UPDATE ON rockdev.areas
FOR EACH ROW EXECUTE FUNCTION platform.touch_updated_at();

CREATE TABLE rockdev.development_sites (
  id uuid PRIMARY KEY,
  area_id uuid REFERENCES rockdev.areas(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 240),
  location geometry(Point, 4326) NOT NULL,
  current_state rockdev.site_state NOT NULL,
  current_version bigint NOT NULL CHECK (current_version > 0),
  promotion_state rockdev.promotion_state NOT NULL DEFAULT 'NOT_READY',
  source_feature_id uuid NOT NULL UNIQUE,
  current_source_version bigint NOT NULL CHECK (current_source_version >= 0),
  created_by uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TRIGGER rockdev_sites_touch_updated_at
BEFORE UPDATE ON rockdev.development_sites
FOR EACH ROW EXECUTE FUNCTION platform.touch_updated_at();

CREATE INDEX rockdev_sites_area_idx ON rockdev.development_sites (area_id);
CREATE INDEX rockdev_sites_location_idx ON rockdev.development_sites USING gist (location);
CREATE INDEX rockdev_sites_state_idx ON rockdev.development_sites (current_state, promotion_state);
CREATE INDEX rockdev_sites_name_trgm_idx ON rockdev.development_sites USING gin (name gin_trgm_ops);

CREATE TABLE rockdev.site_state_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES rockdev.development_sites(id) ON DELETE RESTRICT,
  event_version bigint NOT NULL CHECK (event_version > 0),
  from_state rockdev.site_state,
  to_state rockdev.site_state NOT NULL,
  potential smallint,
  reason text,
  actor_user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  intake_batch_id uuid NOT NULL REFERENCES rockdev.intake_batches(id) ON DELETE RESTRICT,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (site_id, event_version),
  CHECK (potential IS NULL OR potential BETWEEN 1 AND 3),
  CHECK ((to_state = 'SCOUTED' AND potential IS NOT NULL) OR (to_state <> 'SCOUTED' AND potential IS NULL)),
  CHECK (from_state IS NULL OR from_state <> to_state OR reason IS NOT NULL)
);

CREATE TABLE rockdev.scouting_visits (
  id uuid PRIMARY KEY,
  site_id uuid NOT NULL REFERENCES rockdev.development_sites(id) ON DELETE RESTRICT,
  potential smallint NOT NULL CHECK (potential BETWEEN 1 AND 3),
  notes text,
  visited_by uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  visited_at timestamptz NOT NULL,
  source_feature_id uuid NOT NULL UNIQUE,
  source_version bigint NOT NULL CHECK (source_version >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX rockdev_visits_site_idx ON rockdev.scouting_visits (site_id, visited_at DESC);

CREATE TABLE rockdev.boulders (
  id uuid PRIMARY KEY,
  site_id uuid NOT NULL REFERENCES rockdev.development_sites(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 240),
  notes text,
  source_feature_id uuid NOT NULL UNIQUE,
  current_source_version bigint NOT NULL CHECK (current_source_version >= 0),
  created_by uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TRIGGER rockdev_boulders_touch_updated_at
BEFORE UPDATE ON rockdev.boulders
FOR EACH ROW EXECUTE FUNCTION platform.touch_updated_at();

CREATE INDEX rockdev_boulders_site_idx ON rockdev.boulders (site_id);
CREATE INDEX rockdev_boulders_name_trgm_idx ON rockdev.boulders USING gin (name gin_trgm_ops);

CREATE TABLE rockdev.photo_submissions (
  id uuid PRIMARY KEY,
  boulder_id uuid NOT NULL REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  relative_path text NOT NULL CHECK (length(relative_path) BETWEEN 1 AND 1_000),
  submitted_sha256 text NOT NULL CHECK (submitted_sha256 ~ '^[a-f0-9]{64}$'),
  uploader_user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  source_feature_id uuid NOT NULL UNIQUE,
  source_version bigint NOT NULL CHECK (source_version >= 0),
  captured_at timestamptz NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX rockdev_photo_submissions_boulder_idx ON rockdev.photo_submissions (boulder_id);

CREATE TABLE rockdev.protected_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL UNIQUE REFERENCES rockdev.photo_submissions(id) ON DELETE RESTRICT,
  object_key text NOT NULL UNIQUE CHECK (length(object_key) BETWEEN 1 AND 1_000),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size >= 0),
  mime_type text NOT NULL CHECK (length(mime_type) BETWEEN 1 AND 255),
  width integer NOT NULL CHECK (width > 0),
  height integer NOT NULL CHECK (height > 0),
  uploader_user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  frozen_at timestamptz,
  deleted_at timestamptz,
  deleted_by uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  deletion_reason text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((deleted_at IS NULL) = (deleted_by IS NULL)),
  CHECK (deleted_at IS NULL OR deletion_reason IS NOT NULL),
  UNIQUE (sha256, byte_size)
);

CREATE TABLE rockdev.drawing_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  photo_id uuid NOT NULL UNIQUE REFERENCES rockdev.protected_photos(id) ON DELETE RESTRICT,
  session_alias text NOT NULL UNIQUE CHECK (session_alias ~ '^photo-[a-f0-9-]{36}$'),
  background_sha256 text NOT NULL CHECK (background_sha256 ~ '^[a-f0-9]{64}$'),
  state rockdev.drawing_state NOT NULL DEFAULT 'PENDING_PROVISION',
  started_by uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  provisioned_at timestamptz,
  archived_at timestamptz,
  failure_detail text
);

CREATE TABLE rockdev.topo_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drawing_document_id uuid NOT NULL REFERENCES rockdev.drawing_documents(id) ON DELETE RESTRICT,
  stable_code text NOT NULL CHECK (stable_code ~ '^R[0-9]{3,}$'),
  layer_id text NOT NULL CHECK (length(layer_id) BETWEEN 1 AND 255),
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  created_by uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (drawing_document_id, stable_code),
  UNIQUE (drawing_document_id, layer_id)
);

CREATE TABLE rockdev.drawing_exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drawing_document_id uuid NOT NULL REFERENCES rockdev.drawing_documents(id) ON DELETE RESTRICT,
  format text NOT NULL CHECK (format IN ('DPCS', 'ORA', 'PNG')),
  object_key text NOT NULL UNIQUE,
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  background_sha256 text NOT NULL CHECK (background_sha256 ~ '^[a-f0-9]{64}$'),
  background_verified boolean NOT NULL,
  created_by uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (drawing_document_id, format, sha256)
);

CREATE TABLE rockdev.accepted_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  intake_batch_id uuid NOT NULL REFERENCES rockdev.intake_batches(id) ON DELETE RESTRICT,
  entity_type text NOT NULL CHECK (entity_type ~ '^[a-z0-9][a-z0-9._-]*$'),
  entity_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type ~ '^[a-z0-9][a-z0-9._-]*$'),
  event_version bigint NOT NULL CHECK (event_version > 0),
  payload jsonb NOT NULL,
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[a-f0-9]{64}$'),
  actor_user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (entity_type, entity_id, event_version)
);

CREATE TABLE rockdev.catalog_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES rockdev.development_sites(id) ON DELETE RESTRICT,
  proposal_id uuid NOT NULL UNIQUE REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  submitted_site_version bigint NOT NULL CHECK (submitted_site_version > 0),
  submitted_by uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (site_id, submitted_site_version)
);

CREATE TABLE rockdev.outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  topic text NOT NULL CHECK (topic ~ '^[a-z0-9][a-z0-9._-]*$'),
  aggregate_id uuid NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivered_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text
);

CREATE INDEX rockdev_outbox_pending_idx ON rockdev.outbox (id) WHERE delivered_at IS NULL;

CREATE OR REPLACE FUNCTION rockdev.prevent_protected_photo_blob_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.submission_id <> OLD.submission_id
     OR NEW.object_key <> OLD.object_key
     OR NEW.sha256 <> OLD.sha256
     OR NEW.byte_size <> OLD.byte_size
     OR NEW.mime_type <> OLD.mime_type
     OR NEW.width <> OLD.width
     OR NEW.height <> OLD.height
     OR NEW.uploader_user_id <> OLD.uploader_user_id THEN
    RAISE EXCEPTION 'protected photo immutable fields cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_protected_photo_immutable
BEFORE UPDATE ON rockdev.protected_photos
FOR EACH ROW EXECUTE FUNCTION rockdev.prevent_protected_photo_blob_mutation();

CREATE OR REPLACE FUNCTION rockdev.start_topo(
  target_photo_id uuid,
  actor_user_id uuid,
  expected_background_sha256 text
)
RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
  photo rockdev.protected_photos%ROWTYPE;
  document_id uuid;
BEGIN
  IF expected_background_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid background SHA-256';
  END IF;

  SELECT * INTO photo
  FROM rockdev.protected_photos
  WHERE id = target_photo_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'protected photo not found';
  END IF;
  IF photo.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'deleted photo cannot start a topo';
  END IF;
  IF photo.sha256 <> expected_background_sha256 THEN
    RAISE EXCEPTION 'background SHA-256 does not match protected photo';
  END IF;

  SELECT id INTO document_id
  FROM rockdev.drawing_documents
  WHERE photo_id = target_photo_id;

  IF document_id IS NOT NULL THEN
    RETURN document_id;
  END IF;

  document_id := gen_random_uuid();
  UPDATE rockdev.protected_photos
  SET frozen_at = COALESCE(frozen_at, clock_timestamp())
  WHERE id = target_photo_id;

  INSERT INTO rockdev.drawing_documents (
    id,
    photo_id,
    session_alias,
    background_sha256,
    started_by
  ) VALUES (
    document_id,
    target_photo_id,
    'photo-' || target_photo_id::text,
    expected_background_sha256,
    actor_user_id
  );

  INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
  VALUES (
    'drawpile.document.provision',
    document_id,
    jsonb_build_object('drawingDocumentId', document_id, 'photoId', target_photo_id)
  );

  RETURN document_id;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.soft_delete_protected_photo(
  target_photo_id uuid,
  actor_user_id uuid,
  actor_is_admin boolean,
  reason text
)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  photo rockdev.protected_photos%ROWTYPE;
BEGIN
  IF reason IS NULL OR length(btrim(reason)) = 0 THEN
    RAISE EXCEPTION 'deletion reason is required';
  END IF;

  SELECT * INTO photo
  FROM rockdev.protected_photos
  WHERE id = target_photo_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'protected photo not found';
  END IF;
  IF photo.deleted_at IS NOT NULL THEN
    RETURN;
  END IF;
  IF NOT actor_is_admin AND (photo.uploader_user_id <> actor_user_id OR photo.frozen_at IS NOT NULL) THEN
    RAISE EXCEPTION 'photo deletion is not permitted';
  END IF;

  UPDATE rockdev.protected_photos
  SET deleted_at = clock_timestamp(), deleted_by = actor_user_id, deletion_reason = reason
  WHERE id = target_photo_id;

  INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
  VALUES (
    'rockdev.photo.delete.requested',
    target_photo_id,
    jsonb_build_object('photoId', target_photo_id, 'actorUserId', actor_user_id, 'reason', reason)
  );
END;
$$;

