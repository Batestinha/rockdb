-- Rockdev was not deployed before this migration. Refuse to guess project
-- provenance for development rows created against the incomplete foundation.
-- An operator must export and explicitly map such rows before retrying.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM rockdev.intake_batches)
     OR EXISTS (SELECT 1 FROM rockdev.areas)
     OR EXISTS (SELECT 1 FROM rockdev.development_sites)
     OR EXISTS (SELECT 1 FROM rockdev.boulders)
     OR EXISTS (SELECT 1 FROM rockdev.photo_submissions)
     OR EXISTS (SELECT 1 FROM rockdev.protected_photos)
     OR EXISTS (SELECT 1 FROM rockdev.drawing_documents)
     OR EXISTS (SELECT 1 FROM rockdev.topo_lines)
     OR EXISTS (SELECT 1 FROM rockdev.drawing_exports) THEN
    RAISE EXCEPTION
      '007_rockdev_workflow requires an empty pre-release Rockdev ledger; explicit project provenance migration is required';
  END IF;
END;
$$;

CREATE TYPE rockdev.reconciliation_outcome AS ENUM (
  'APPLIED',
  'APPLIED_WITH_QUARANTINE'
);
CREATE TYPE rockdev.source_operation AS ENUM ('UPSERT', 'DELETE');
CREATE TYPE rockdev.photo_source_kind AS ENUM ('MERGIN', 'DIRECT');
CREATE TYPE rockdev.upload_intent_state AS ENUM ('PENDING', 'COMPLETED', 'CANCELLED', 'EXPIRED');
CREATE TYPE rockdev.photo_freeze_state AS ENUM ('AVAILABLE', 'FROZEN');
CREATE TYPE rockdev.line_state AS ENUM ('ACTIVE', 'WITHDRAWN');
CREATE TYPE rockdev.drawing_freeze_state AS ENUM ('EDITABLE', 'FREEZING', 'FROZEN');
CREATE TYPE rockdev.media_purge_state AS ENUM ('PENDING', 'DELIVERED', 'CANCELLED');
CREATE TYPE rockdev.export_job_state AS ENUM (
  'QUEUED',
  'RUNNING',
  'VERIFYING',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED'
);
CREATE TYPE rockdev.export_artifact_kind AS ENUM (
  'RAW_DPREC',
  'ACL_FILTERED_DPREC',
  'DENIED_MESSAGE_AUDIT',
  'DPCS',
  'ORA',
  'PNG'
);
CREATE TYPE rockdev.adapter_execution_state AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED');
CREATE DOMAIN rockdev.drawpile_history_counter AS bigint
  CHECK (VALUE BETWEEN 0 AND 4294967295);

CREATE TABLE rockdev.mergin_projects (
  id text PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 255),
  provider_namespace text NOT NULL CHECK (length(provider_namespace) BETWEEN 1 AND 255),
  project_path text NOT NULL CHECK (length(project_path) BETWEEN 1 AND 500),
  field_schema_version text NOT NULL CHECK (length(field_schema_version) BETWEEN 1 AND 255),
  enabled boolean NOT NULL DEFAULT false,
  last_reconciled_version bigint NOT NULL DEFAULT -1 CHECK (last_reconciled_version >= -1),
  last_changeset_sha256 text CHECK (last_changeset_sha256 ~ '^[a-f0-9]{64}$'),
  last_reconciled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (provider_namespace, project_path),
  CHECK (
    (last_reconciled_version = -1 AND last_changeset_sha256 IS NULL AND last_reconciled_at IS NULL)
    OR
    (last_reconciled_version >= 0 AND last_changeset_sha256 IS NOT NULL AND last_reconciled_at IS NOT NULL)
  )
);

CREATE TRIGGER rockdev_mergin_projects_touch_updated_at
BEFORE UPDATE ON rockdev.mergin_projects
FOR EACH ROW EXECUTE FUNCTION platform.touch_updated_at();

CREATE TABLE rockdev.mergin_project_memberships (
  project_id text NOT NULL REFERENCES rockdev.mergin_projects(id) ON DELETE RESTRICT,
  mergin_username text NOT NULL REFERENCES rockdev.mergin_account_projections(mergin_username) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  active boolean NOT NULL DEFAULT true,
  granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  PRIMARY KEY (project_id, mergin_username),
  UNIQUE (project_id, user_id),
  CHECK ((active AND revoked_at IS NULL) OR (NOT active AND revoked_at IS NOT NULL))
);

ALTER TABLE rockdev.intake_batches
  RENAME COLUMN accepted_at TO reconciled_at;
ALTER TABLE rockdev.intake_batches
  ADD COLUMN field_schema_version text NOT NULL CHECK (length(field_schema_version) BETWEEN 1 AND 255),
  ADD COLUMN outcome rockdev.reconciliation_outcome NOT NULL,
  ADD COLUMN change_count integer NOT NULL CHECK (change_count >= 0),
  ADD COLUMN applied_count integer NOT NULL CHECK (applied_count >= 0),
  ADD COLUMN quarantined_count integer NOT NULL CHECK (quarantined_count >= 0),
  ADD CONSTRAINT rockdev_intake_batch_counts_match
    CHECK (change_count = applied_count + quarantined_count),
  ADD CONSTRAINT rockdev_intake_batch_project_fk
    FOREIGN KEY (project_id) REFERENCES rockdev.mergin_projects(id) ON DELETE RESTRICT;
ALTER TABLE rockdev.intake_batches
  DROP CONSTRAINT intake_batches_project_id_changeset_sha256_key;

ALTER TABLE rockdev.mergin_projects
  ADD COLUMN last_reconciled_batch_id uuid REFERENCES rockdev.intake_batches(id) ON DELETE RESTRICT,
  ADD CONSTRAINT rockdev_mergin_project_cursor_batch_check CHECK (
    (last_reconciled_version = -1 AND last_reconciled_batch_id IS NULL)
    OR
    (last_reconciled_version >= 0 AND last_reconciled_batch_id IS NOT NULL)
  );

CREATE OR REPLACE FUNCTION rockdev.advance_mergin_project_cursor()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  registered_project rockdev.mergin_projects%ROWTYPE;
BEGIN
  SELECT * INTO registered_project
  FROM rockdev.mergin_projects
  WHERE id = NEW.project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown Mergin project %', NEW.project_id;
  END IF;
  IF NOT registered_project.enabled THEN
    RAISE EXCEPTION 'Mergin project % is disabled', NEW.project_id;
  END IF;
  IF NEW.field_schema_version <> registered_project.field_schema_version THEN
    RAISE EXCEPTION 'field schema version does not match registered project';
  END IF;
  IF NEW.project_version <> registered_project.last_reconciled_version + 1 THEN
    RAISE EXCEPTION 'Mergin project version gap: expected %, received %',
      registered_project.last_reconciled_version + 1, NEW.project_version;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.mergin_project_memberships AS membership
    JOIN rockdev.mergin_account_projections AS account
      ON account.mergin_username = membership.mergin_username
     AND account.user_id = membership.user_id
    WHERE membership.project_id = NEW.project_id
      AND membership.mergin_username = NEW.mergin_author
      AND membership.user_id = NEW.actor_user_id
      AND membership.active
      AND account.active
  ) THEN
    RAISE EXCEPTION 'Mergin author has no active project account projection';
  END IF;

  UPDATE rockdev.mergin_projects
  SET last_reconciled_version = NEW.project_version,
      last_changeset_sha256 = NEW.changeset_sha256,
      last_reconciled_at = NEW.reconciled_at,
      last_reconciled_batch_id = NEW.id
  WHERE id = NEW.project_id;

  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_intake_batch_advances_cursor
AFTER INSERT ON rockdev.intake_batches
FOR EACH ROW EXECUTE FUNCTION rockdev.advance_mergin_project_cursor();

ALTER TABLE rockdev.quarantined_changes
  ADD COLUMN intake_batch_id uuid NOT NULL REFERENCES rockdev.intake_batches(id) ON DELETE RESTRICT,
  ADD COLUMN operation rockdev.source_operation NOT NULL,
  ADD COLUMN entity_kind text NOT NULL CHECK (entity_kind IN ('AREA', 'SITE', 'BOULDER', 'PHOTO_SUBMISSION')),
  ADD COLUMN feature_id uuid NOT NULL,
  DROP COLUMN project_id,
  DROP COLUMN project_version,
  DROP COLUMN source_entity_ref,
  ADD CONSTRAINT rockdev_quarantine_feature_once
    UNIQUE (intake_batch_id, entity_kind, feature_id),
  ADD CONSTRAINT rockdev_source_delete_is_quarantined
    CHECK (operation <> 'DELETE' OR reason_code = 'source_delete_requires_curator');

ALTER TABLE rockdev.areas
  ALTER COLUMN id SET DEFAULT gen_random_uuid(),
  ADD COLUMN source_project_id text NOT NULL REFERENCES rockdev.mergin_projects(id) ON DELETE RESTRICT,
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN archived_by uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  ADD COLUMN archive_reason text,
  DROP CONSTRAINT areas_source_feature_id_key,
  ADD CONSTRAINT rockdev_area_source_feature_unique UNIQUE (source_project_id, source_feature_id),
  ADD CONSTRAINT rockdev_area_archive_complete CHECK (
    (archived_at IS NULL AND archived_by IS NULL AND archive_reason IS NULL)
    OR
    (archived_at IS NOT NULL AND archived_by IS NOT NULL AND archive_reason IS NOT NULL AND length(btrim(archive_reason)) > 0)
  );

ALTER TABLE rockdev.development_sites
  RENAME COLUMN current_version TO current_state_version;
ALTER TABLE rockdev.development_sites
  ALTER COLUMN id SET DEFAULT gen_random_uuid(),
  ADD COLUMN source_project_id text NOT NULL REFERENCES rockdev.mergin_projects(id) ON DELETE RESTRICT,
  ADD COLUMN current_potential smallint,
  ADD COLUMN aggregate_revision bigint NOT NULL DEFAULT 1 CHECK (aggregate_revision > 0),
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN archived_by uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  ADD COLUMN archive_reason text,
  DROP CONSTRAINT development_sites_source_feature_id_key,
  ADD CONSTRAINT rockdev_site_source_feature_unique UNIQUE (source_project_id, source_feature_id),
  ADD CONSTRAINT rockdev_site_current_potential_check CHECK (
    (current_state = 'SCOUTED' AND current_potential IS NOT NULL AND current_potential BETWEEN 1 AND 3)
    OR
    (current_state <> 'SCOUTED' AND current_potential IS NULL)
  ),
  ADD CONSTRAINT rockdev_site_archive_complete CHECK (
    (archived_at IS NULL AND archived_by IS NULL AND archive_reason IS NULL)
    OR
    (archived_at IS NOT NULL AND archived_by IS NOT NULL AND archive_reason IS NOT NULL AND length(btrim(archive_reason)) > 0)
  );

DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'rockdev.site_state_events'::regclass
      AND contype = 'c'
  LOOP
    EXECUTE format('ALTER TABLE rockdev.site_state_events DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END;
$$;

ALTER TABLE rockdev.site_state_events
  RENAME COLUMN reason TO transition_reason;
ALTER TABLE rockdev.site_state_events
  ADD COLUMN accepted_event_id bigint REFERENCES rockdev.accepted_events(id) ON DELETE RESTRICT,
  ADD CONSTRAINT rockdev_site_state_event_version_positive CHECK (event_version > 0),
  ADD CONSTRAINT rockdev_site_state_event_potential_check CHECK (
    (to_state = 'SCOUTED' AND potential IS NOT NULL AND potential BETWEEN 1 AND 3)
    OR
    (to_state <> 'SCOUTED' AND potential IS NULL)
  ),
  ADD CONSTRAINT rockdev_site_state_event_transition_check CHECK (
    from_state IS NULL
    OR (from_state <> to_state AND transition_reason IS NOT NULL AND length(btrim(transition_reason)) > 0)
  );

ALTER TABLE rockdev.scouting_visits
  ALTER COLUMN id SET DEFAULT gen_random_uuid(),
  ADD COLUMN source_project_id text NOT NULL REFERENCES rockdev.mergin_projects(id) ON DELETE RESTRICT,
  ADD COLUMN intake_batch_id uuid NOT NULL REFERENCES rockdev.intake_batches(id) ON DELETE RESTRICT,
  DROP CONSTRAINT scouting_visits_source_feature_id_key,
  ADD CONSTRAINT rockdev_visit_source_observation_unique
    UNIQUE (source_project_id, source_feature_id, source_version);

ALTER TABLE rockdev.boulders
  ALTER COLUMN id SET DEFAULT gen_random_uuid(),
  ADD COLUMN source_project_id text NOT NULL REFERENCES rockdev.mergin_projects(id) ON DELETE RESTRICT,
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN archived_by uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  ADD COLUMN archive_reason text,
  DROP CONSTRAINT boulders_source_feature_id_key,
  ADD CONSTRAINT rockdev_boulder_source_feature_unique UNIQUE (source_project_id, source_feature_id),
  ADD CONSTRAINT rockdev_boulder_archive_complete CHECK (
    (archived_at IS NULL AND archived_by IS NULL AND archive_reason IS NULL)
    OR
    (archived_at IS NOT NULL AND archived_by IS NOT NULL AND archive_reason IS NOT NULL AND length(btrim(archive_reason)) > 0)
  );

CREATE TABLE rockdev.photo_upload_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boulder_id uuid NOT NULL REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  uploader_user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  original_file_name text NOT NULL CHECK (length(btrim(original_file_name)) BETWEEN 1 AND 255),
  staged_object_key text NOT NULL UNIQUE CHECK (length(staged_object_key) BETWEEN 1 AND 1_000),
  expected_sha256 text NOT NULL CHECK (expected_sha256 ~ '^[a-f0-9]{64}$'),
  expected_byte_size bigint NOT NULL CHECK (expected_byte_size > 0),
  expected_mime_type text NOT NULL CHECK (length(expected_mime_type) BETWEEN 1 AND 255),
  expected_width integer NOT NULL CHECK (expected_width > 0),
  expected_height integer NOT NULL CHECK (expected_height > 0),
  captured_at timestamptz NOT NULL,
  state rockdev.upload_intent_state NOT NULL DEFAULT 'PENDING',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  completed_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((state = 'COMPLETED') = (completed_at IS NOT NULL))
);

ALTER TABLE rockdev.photo_submissions
  ALTER COLUMN id SET DEFAULT gen_random_uuid(),
  ALTER COLUMN relative_path DROP NOT NULL,
  ALTER COLUMN source_feature_id DROP NOT NULL,
  ALTER COLUMN source_version DROP NOT NULL,
  ADD COLUMN source_kind rockdev.photo_source_kind NOT NULL,
  ADD COLUMN source_project_id text REFERENCES rockdev.mergin_projects(id) ON DELETE RESTRICT,
  ADD COLUMN upload_intent_id uuid REFERENCES rockdev.photo_upload_intents(id) ON DELETE RESTRICT,
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN archived_by uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  ADD COLUMN archive_reason text,
  DROP CONSTRAINT photo_submissions_source_feature_id_key,
  ADD CONSTRAINT rockdev_photo_submission_source_shape CHECK (
    (
      source_kind = 'MERGIN'
      AND source_project_id IS NOT NULL
      AND source_feature_id IS NOT NULL
      AND source_version IS NOT NULL
      AND relative_path IS NOT NULL
      AND upload_intent_id IS NULL
    )
    OR
    (
      source_kind = 'DIRECT'
      AND source_project_id IS NULL
      AND source_feature_id IS NULL
      AND source_version IS NULL
      AND relative_path IS NULL
      AND upload_intent_id IS NOT NULL
    )
  ),
  ADD CONSTRAINT rockdev_photo_submission_archive_complete CHECK (
    (archived_at IS NULL AND archived_by IS NULL AND archive_reason IS NULL)
    OR
    (archived_at IS NOT NULL AND archived_by IS NOT NULL AND archive_reason IS NOT NULL AND length(btrim(archive_reason)) > 0)
  );

CREATE UNIQUE INDEX rockdev_photo_submission_mergin_feature_unique
ON rockdev.photo_submissions (source_project_id, source_feature_id)
WHERE source_kind = 'MERGIN';

CREATE UNIQUE INDEX rockdev_photo_submission_upload_intent_unique
ON rockdev.photo_submissions (upload_intent_id)
WHERE source_kind = 'DIRECT';

CREATE TABLE rockdev.media_blobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  object_key text NOT NULL UNIQUE CHECK (length(object_key) BETWEEN 1 AND 1_000),
  sha256 text NOT NULL UNIQUE CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size > 0),
  mime_type text NOT NULL CHECK (length(mime_type) BETWEEN 1 AND 255),
  width integer NOT NULL CHECK (width > 0),
  height integer NOT NULL CHECK (height > 0),
  verified_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  purged_at timestamptz
);

DROP TRIGGER rockdev_protected_photo_immutable ON rockdev.protected_photos;
DROP FUNCTION rockdev.prevent_protected_photo_blob_mutation();

ALTER TABLE rockdev.protected_photos
  ADD COLUMN blob_id uuid NOT NULL REFERENCES rockdev.media_blobs(id) ON DELETE RESTRICT,
  ADD COLUMN canonical_pixel_sha256 text NOT NULL CHECK (canonical_pixel_sha256 ~ '^[a-f0-9]{64}$'),
  ADD COLUMN pixel_decoder_sha256 text NOT NULL CHECK (pixel_decoder_sha256 ~ '^[a-f0-9]{64}$'),
  ADD COLUMN canonical_pixel_encoding text NOT NULL DEFAULT 'RGBA8_SRGB'
    CHECK (canonical_pixel_encoding = 'RGBA8_SRGB'),
  ADD COLUMN freeze_state rockdev.photo_freeze_state NOT NULL DEFAULT 'AVAILABLE',
  DROP COLUMN object_key,
  DROP COLUMN sha256,
  DROP COLUMN byte_size,
  DROP COLUMN mime_type,
  DROP COLUMN width,
  DROP COLUMN height,
  ADD CONSTRAINT rockdev_protected_photo_freeze_state_check CHECK (
    (freeze_state = 'AVAILABLE' AND frozen_at IS NULL)
    OR (freeze_state = 'FROZEN' AND frozen_at IS NOT NULL)
  );

CREATE OR REPLACE FUNCTION rockdev.prevent_media_blob_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.object_key <> OLD.object_key
     OR NEW.sha256 <> OLD.sha256
     OR NEW.byte_size <> OLD.byte_size
     OR NEW.mime_type <> OLD.mime_type
     OR NEW.width <> OLD.width
     OR NEW.height <> OLD.height
     OR NEW.verified_at <> OLD.verified_at
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'verified media blob fields cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_media_blob_immutable
BEFORE UPDATE ON rockdev.media_blobs
FOR EACH ROW EXECUTE FUNCTION rockdev.prevent_media_blob_mutation();

CREATE OR REPLACE FUNCTION rockdev.prevent_protected_photo_ownership_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.submission_id <> OLD.submission_id
     OR NEW.blob_id <> OLD.blob_id
     OR NEW.canonical_pixel_sha256 <> OLD.canonical_pixel_sha256
     OR NEW.pixel_decoder_sha256 <> OLD.pixel_decoder_sha256
     OR NEW.canonical_pixel_encoding <> OLD.canonical_pixel_encoding
     OR NEW.uploader_user_id <> OLD.uploader_user_id
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'protected photo ownership fields cannot be changed';
  END IF;
  IF OLD.freeze_state = 'FROZEN' AND (
    NEW.freeze_state IS DISTINCT FROM OLD.freeze_state
    OR NEW.frozen_at IS DISTINCT FROM OLD.frozen_at
  ) THEN
    RAISE EXCEPTION 'protected photo freeze cannot be changed';
  END IF;
  IF OLD.deleted_at IS NOT NULL AND (
    NEW.deleted_at IS DISTINCT FROM OLD.deleted_at
    OR NEW.deleted_by IS DISTINCT FROM OLD.deleted_by
    OR NEW.deletion_reason IS DISTINCT FROM OLD.deletion_reason
  ) THEN
    RAISE EXCEPTION 'protected photo deletion record cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_protected_photo_immutable
BEFORE UPDATE ON rockdev.protected_photos
FOR EACH ROW EXECUTE FUNCTION rockdev.prevent_protected_photo_ownership_mutation();

ALTER TABLE rockdev.drawing_documents
  RENAME COLUMN background_sha256 TO background_pixel_sha256;
ALTER TABLE rockdev.drawing_documents
  ADD COLUMN background_blob_id uuid NOT NULL REFERENCES rockdev.media_blobs(id) ON DELETE RESTRICT,
  ADD COLUMN drawpile_session_ulid text UNIQUE
    CHECK (drawpile_session_ulid ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  ADD COLUMN drawpile_photo_layer_id bigint
    CHECK (drawpile_photo_layer_id BETWEEN 1 AND 8388607),
  ADD COLUMN provisioning_idempotency_key text NOT NULL UNIQUE
    CHECK (length(provisioning_idempotency_key) BETWEEN 1 AND 255),
  ADD COLUMN bootstrap_contract jsonb NOT NULL,
  ADD COLUMN bootstrap_contract_sha256 text NOT NULL
    CHECK (bootstrap_contract_sha256 ~ '^[a-f0-9]{64}$'),
  ADD COLUMN expected_admin_description text NOT NULL
    CHECK (length(expected_admin_description) BETWEEN 1 AND 2_000),
  ADD COLUMN expected_admin_description_sha256 text NOT NULL
    CHECK (expected_admin_description_sha256 ~ '^[a-f0-9]{64}$'),
  ADD COLUMN session_reset_threshold integer NOT NULL DEFAULT 0
    CHECK (session_reset_threshold = 0),
  ADD COLUMN export_freeze_state rockdev.drawing_freeze_state NOT NULL DEFAULT 'EDITABLE',
  ADD COLUMN export_lease_job_id uuid,
  ADD COLUMN export_lease_expires_at timestamptz,
  ADD COLUMN frozen_cut_session_ulid text
    CHECK (frozen_cut_session_ulid ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  ADD COLUMN frozen_cut_reset_start_id rockdev.drawpile_history_counter,
  ADD COLUMN frozen_cut_history_position rockdev.drawpile_history_counter,
  ADD CONSTRAINT rockdev_drawing_export_freeze_shape CHECK (
    (
      export_freeze_state = 'EDITABLE'
      AND export_lease_job_id IS NULL
      AND export_lease_expires_at IS NULL
      AND frozen_cut_session_ulid IS NULL
      AND frozen_cut_reset_start_id IS NULL
      AND frozen_cut_history_position IS NULL
    )
    OR
    (
      export_freeze_state = 'FREEZING'
      AND export_lease_job_id IS NOT NULL
      AND export_lease_expires_at IS NOT NULL
      AND frozen_cut_session_ulid IS NULL
      AND frozen_cut_reset_start_id IS NULL
      AND frozen_cut_history_position IS NULL
    )
    OR
    (
      export_freeze_state = 'FROZEN'
      AND export_lease_job_id IS NOT NULL
      AND export_lease_expires_at IS NOT NULL
      AND frozen_cut_session_ulid IS NOT NULL
      AND frozen_cut_reset_start_id IS NOT NULL
      AND frozen_cut_history_position IS NOT NULL
    )
  );

CREATE OR REPLACE FUNCTION rockdev.prevent_drawing_background_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.photo_id <> OLD.photo_id
     OR NEW.background_blob_id <> OLD.background_blob_id
     OR NEW.background_pixel_sha256 <> OLD.background_pixel_sha256
     OR NEW.session_alias <> OLD.session_alias
     OR NEW.provisioning_idempotency_key <> OLD.provisioning_idempotency_key
     OR NEW.bootstrap_contract <> OLD.bootstrap_contract
     OR NEW.bootstrap_contract_sha256 <> OLD.bootstrap_contract_sha256
     OR NEW.expected_admin_description <> OLD.expected_admin_description
     OR NEW.expected_admin_description_sha256 <> OLD.expected_admin_description_sha256
     OR NEW.session_reset_threshold <> OLD.session_reset_threshold
     OR NEW.started_by <> OLD.started_by
     OR NEW.started_at <> OLD.started_at THEN
    RAISE EXCEPTION 'drawing background identity cannot be changed';
  END IF;
  IF OLD.drawpile_session_ulid IS NOT NULL
     AND NEW.drawpile_session_ulid IS DISTINCT FROM OLD.drawpile_session_ulid THEN
    RAISE EXCEPTION 'Drawpile session ULID can only be assigned once';
  END IF;
  IF OLD.drawpile_photo_layer_id IS NOT NULL
     AND NEW.drawpile_photo_layer_id IS DISTINCT FROM OLD.drawpile_photo_layer_id THEN
    RAISE EXCEPTION 'Drawpile PHOTO layer ID can only be assigned once';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_drawing_background_immutable
BEFORE UPDATE ON rockdev.drawing_documents
FOR EACH ROW EXECUTE FUNCTION rockdev.prevent_drawing_background_mutation();

CREATE SEQUENCE rockdev.topo_line_code_sequence START WITH 1;
ALTER TABLE rockdev.topo_lines
  ALTER COLUMN stable_code SET DEFAULT ('R' || lpad(nextval('rockdev.topo_line_code_sequence')::text, 6, '0')),
  DROP CONSTRAINT topo_lines_drawing_document_id_layer_id_key,
  DROP COLUMN layer_id,
  ADD COLUMN semantic_layer_id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN drawpile_layer_id bigint CHECK (drawpile_layer_id BETWEEN 1 AND 8388607),
  ADD COLUMN brush_policy text NOT NULL DEFAULT 'TRUSTED_ROUTE_BRUSH_ONLY'
    CHECK (brush_policy = 'TRUSTED_ROUTE_BRUSH_ONLY'),
  ADD COLUMN state rockdev.line_state NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN problem_name text NOT NULL CHECK (length(btrim(problem_name)) BETWEEN 1 AND 240),
  ADD COLUMN grade_system text CHECK (grade_system IS NULL OR length(btrim(grade_system)) BETWEEN 1 AND 50),
  ADD COLUMN grade_value text CHECK (grade_value IS NULL OR length(btrim(grade_value)) BETWEEN 1 AND 50),
  ADD COLUMN description text CHECK (description IS NULL OR length(description) <= 10000),
  ADD COLUMN target_catalog_entity_id uuid,
  ADD COLUMN base_catalog_version integer CHECK (base_catalog_version > 0),
  ADD COLUMN withdrawn_at timestamptz,
  ADD COLUMN withdrawn_by uuid REFERENCES iam.users(id) ON DELETE RESTRICT,
  ADD COLUMN withdrawal_reason text,
  ADD CONSTRAINT rockdev_topo_line_catalog_target_pair CHECK (
    (target_catalog_entity_id IS NULL) = (base_catalog_version IS NULL)
  ),
  ADD CONSTRAINT rockdev_topo_line_lifecycle_check CHECK (
    (state = 'ACTIVE' AND withdrawn_at IS NULL AND withdrawn_by IS NULL AND withdrawal_reason IS NULL)
    OR
    (state = 'WITHDRAWN' AND withdrawn_at IS NOT NULL AND withdrawn_by IS NOT NULL AND withdrawal_reason IS NOT NULL AND length(btrim(withdrawal_reason)) > 0)
  ),
  ADD CONSTRAINT rockdev_topo_line_semantic_layer_unique
    UNIQUE (drawing_document_id, semantic_layer_id),
  ADD CONSTRAINT rockdev_topo_line_drawpile_layer_unique
    UNIQUE (drawing_document_id, drawpile_layer_id);

CREATE OR REPLACE FUNCTION rockdev.prevent_topo_line_identity_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.drawing_document_id <> OLD.drawing_document_id
     OR NEW.stable_code <> OLD.stable_code
     OR NEW.semantic_layer_id <> OLD.semantic_layer_id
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

CREATE TRIGGER rockdev_topo_line_identity_immutable
BEFORE UPDATE ON rockdev.topo_lines
FOR EACH ROW EXECUTE FUNCTION rockdev.prevent_topo_line_identity_mutation();

CREATE OR REPLACE FUNCTION rockdev.reject_immutable_row_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME;
END;
$$;

DROP TABLE rockdev.drawing_exports;

CREATE TABLE rockdev.drawing_export_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drawing_document_id uuid NOT NULL REFERENCES rockdev.drawing_documents(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 1 AND 255),
  adapter_cut_session_ulid text
    CHECK (adapter_cut_session_ulid ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  adapter_cut_reset_start_id rockdev.drawpile_history_counter,
  adapter_cut_history_position rockdev.drawpile_history_counter,
  cut_assigned_at timestamptz,
  cut_assignment_execution_key text,
  state rockdev.export_job_state NOT NULL DEFAULT 'QUEUED',
  requested_by uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  started_at timestamptz,
  completed_at timestamptz,
  failure_detail text,
  CHECK (
    (state = 'QUEUED' AND started_at IS NULL AND completed_at IS NULL AND failure_detail IS NULL AND adapter_cut_session_ulid IS NULL)
    OR (state = 'RUNNING' AND started_at IS NOT NULL AND completed_at IS NULL AND failure_detail IS NULL)
    OR (state = 'VERIFYING' AND started_at IS NOT NULL AND completed_at IS NULL AND failure_detail IS NULL AND adapter_cut_session_ulid IS NOT NULL)
    OR (state = 'SUCCEEDED' AND started_at IS NOT NULL AND completed_at IS NOT NULL AND failure_detail IS NULL AND adapter_cut_session_ulid IS NOT NULL)
    OR (state = 'FAILED' AND started_at IS NOT NULL AND completed_at IS NOT NULL AND failure_detail IS NOT NULL AND length(btrim(failure_detail)) > 0)
    OR (state = 'CANCELLED' AND completed_at IS NOT NULL)
  ),
  CHECK (
    (
      adapter_cut_session_ulid IS NULL
      AND adapter_cut_reset_start_id IS NULL
      AND adapter_cut_history_position IS NULL
      AND cut_assigned_at IS NULL
      AND cut_assignment_execution_key IS NULL
    )
    OR
    (
      adapter_cut_session_ulid IS NOT NULL
      AND adapter_cut_reset_start_id IS NOT NULL
      AND adapter_cut_history_position IS NOT NULL
      AND cut_assigned_at IS NOT NULL
      AND cut_assignment_execution_key IS NOT NULL
    )
  )
);

CREATE UNIQUE INDEX rockdev_drawing_export_active_job_unique
ON rockdev.drawing_export_jobs (drawing_document_id)
WHERE state IN ('QUEUED', 'RUNNING', 'VERIFYING');

ALTER TABLE rockdev.drawing_documents
  ADD CONSTRAINT rockdev_drawing_export_lease_job_fk
  FOREIGN KEY (export_lease_job_id) REFERENCES rockdev.drawing_export_jobs(id) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION rockdev.prevent_export_job_identity_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.drawing_document_id <> OLD.drawing_document_id
     OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.requested_by <> OLD.requested_by
     OR NEW.requested_at <> OLD.requested_at THEN
    RAISE EXCEPTION 'export request identity cannot be changed';
  END IF;
  IF OLD.adapter_cut_session_ulid IS NOT NULL AND (
    NEW.adapter_cut_session_ulid IS DISTINCT FROM OLD.adapter_cut_session_ulid
    OR NEW.adapter_cut_reset_start_id IS DISTINCT FROM OLD.adapter_cut_reset_start_id
    OR NEW.adapter_cut_history_position IS DISTINCT FROM OLD.adapter_cut_history_position
    OR NEW.cut_assigned_at IS DISTINCT FROM OLD.cut_assigned_at
    OR NEW.cut_assignment_execution_key IS DISTINCT FROM OLD.cut_assignment_execution_key
  ) THEN
    RAISE EXCEPTION 'adapter-assigned cut index cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_export_job_identity_immutable
BEFORE UPDATE ON rockdev.drawing_export_jobs
FOR EACH ROW EXECUTE FUNCTION rockdev.prevent_export_job_identity_mutation();

CREATE TABLE rockdev.drawing_export_bundles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  export_job_id uuid NOT NULL UNIQUE REFERENCES rockdev.drawing_export_jobs(id) ON DELETE RESTRICT,
  drawing_document_id uuid NOT NULL REFERENCES rockdev.drawing_documents(id) ON DELETE RESTRICT,
  cut_session_ulid text NOT NULL CHECK (cut_session_ulid ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  cut_reset_start_id rockdev.drawpile_history_counter NOT NULL,
  cut_history_position rockdev.drawpile_history_counter NOT NULL,
  manifest jsonb NOT NULL,
  manifest_sha256 text NOT NULL CHECK (manifest_sha256 ~ '^[a-f0-9]{64}$'),
  bundle_sha256 text NOT NULL UNIQUE CHECK (bundle_sha256 ~ '^[a-f0-9]{64}$'),
  background_blob_sha256 text NOT NULL CHECK (background_blob_sha256 ~ '^[a-f0-9]{64}$'),
  background_pixel_sha256 text NOT NULL CHECK (background_pixel_sha256 ~ '^[a-f0-9]{64}$'),
  replayed_background_pixel_sha256 text NOT NULL CHECK (replayed_background_pixel_sha256 ~ '^[a-f0-9]{64}$'),
  raw_history_sha256 text NOT NULL CHECK (raw_history_sha256 ~ '^[a-f0-9]{64}$'),
  filtered_history_sha256 text NOT NULL CHECK (filtered_history_sha256 ~ '^[a-f0-9]{64}$'),
  denied_message_count bigint NOT NULL CHECK (denied_message_count >= 0),
  denied_message_audit_sha256 text NOT NULL CHECK (denied_message_audit_sha256 ~ '^[a-f0-9]{64}$'),
  annotation_message_count bigint NOT NULL CHECK (annotation_message_count = 0),
  operator_put_image_count bigint NOT NULL CHECK (operator_put_image_count >= 0),
  untrusted_put_image_count bigint NOT NULL CHECK (untrusted_put_image_count = 0),
  photo_drawpile_layer_id bigint NOT NULL CHECK (photo_drawpile_layer_id BETWEEN 1 AND 8388607),
  photo_layer_bottom_verified boolean NOT NULL CHECK (photo_layer_bottom_verified),
  active_line_mapping_verified boolean NOT NULL CHECK (active_line_mapping_verified),
  route_brush_policy_verified boolean NOT NULL CHECK (route_brush_policy_verified),
  caught_up_index_echo_verified boolean NOT NULL CHECK (caught_up_index_echo_verified),
  observed_admin_description_sha256 text NOT NULL
    CHECK (observed_admin_description_sha256 ~ '^[a-f0-9]{64}$'),
  raw_recording_seal_sha256 text NOT NULL
    CHECK (raw_recording_seal_sha256 ~ '^[a-f0-9]{64}$'),
  raw_recording_sealed_at timestamptz NOT NULL,
  replay_tool_digest_sha256 text NOT NULL CHECK (replay_tool_digest_sha256 ~ '^[a-f0-9]{64}$'),
  protocol_digest_sha256 text NOT NULL CHECK (protocol_digest_sha256 ~ '^[a-f0-9]{64}$'),
  acl_verified boolean NOT NULL CHECK (acl_verified),
  replay_verified boolean NOT NULL CHECK (replay_verified),
  verifier_service_id text NOT NULL CHECK (length(verifier_service_id) BETWEEN 1 AND 255),
  verifier_key_id text NOT NULL CHECK (length(verifier_key_id) BETWEEN 1 AND 255),
  verification_signature text NOT NULL
    CHECK (verification_signature ~ '^[A-Za-z0-9_-]{43,}$'),
  verified_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (drawing_document_id, cut_session_ulid, cut_reset_start_id, cut_history_position),
  CHECK (replayed_background_pixel_sha256 = background_pixel_sha256)
);

CREATE OR REPLACE FUNCTION rockdev.validate_export_bundle_job()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  export_job rockdev.drawing_export_jobs%ROWTYPE;
  photo_layer_id bigint;
  document_session_ulid text;
  document_background_pixel_sha256 text;
  document_background_blob_sha256 text;
  document_freeze_state rockdev.drawing_freeze_state;
  document_lease_job_id uuid;
  document_frozen_cut_session_ulid text;
  document_frozen_cut_reset_start_id rockdev.drawpile_history_counter;
  document_frozen_cut_history_position rockdev.drawpile_history_counter;
  expected_admin_description_sha256 text;
BEGIN
  SELECT * INTO export_job
  FROM rockdev.drawing_export_jobs
  WHERE id = NEW.export_job_id
  FOR UPDATE;

  IF export_job.drawing_document_id <> NEW.drawing_document_id
     OR export_job.adapter_cut_session_ulid IS DISTINCT FROM NEW.cut_session_ulid
     OR export_job.adapter_cut_reset_start_id IS DISTINCT FROM NEW.cut_reset_start_id
     OR export_job.adapter_cut_history_position IS DISTINCT FROM NEW.cut_history_position
     OR export_job.state NOT IN ('VERIFYING', 'SUCCEEDED') THEN
    RAISE EXCEPTION 'export bundle does not match its adapter-assigned job cutoff';
  END IF;
  IF NEW.manifest #>> '{historyIndex,sessionUlid}' IS DISTINCT FROM NEW.cut_session_ulid
     OR NEW.manifest #>> '{historyIndex,resetStartId}' IS DISTINCT FROM NEW.cut_reset_start_id::text
     OR NEW.manifest #>> '{historyIndex,historyPosition}' IS DISTINCT FROM NEW.cut_history_position::text
     OR NEW.manifest ->> 'rawHistorySha256' IS DISTINCT FROM NEW.raw_history_sha256
     OR NEW.manifest ->> 'filteredHistorySha256' IS DISTINCT FROM NEW.filtered_history_sha256
     OR NEW.manifest ->> 'backgroundPixelSha256' IS DISTINCT FROM NEW.background_pixel_sha256 THEN
    RAISE EXCEPTION 'export manifest does not match its structured history and replay hashes';
  END IF;
  SELECT
    document.drawpile_photo_layer_id,
    document.drawpile_session_ulid,
    document.background_pixel_sha256,
    blob.sha256,
    document.export_freeze_state,
    document.export_lease_job_id,
    document.frozen_cut_session_ulid,
    document.frozen_cut_reset_start_id,
    document.frozen_cut_history_position,
    document.expected_admin_description_sha256
  INTO
    photo_layer_id,
    document_session_ulid,
    document_background_pixel_sha256,
    document_background_blob_sha256,
    document_freeze_state,
    document_lease_job_id,
    document_frozen_cut_session_ulid,
    document_frozen_cut_reset_start_id,
    document_frozen_cut_history_position,
    expected_admin_description_sha256
  FROM rockdev.drawing_documents AS document
  JOIN rockdev.media_blobs AS blob ON blob.id = document.background_blob_id
  WHERE document.id = NEW.drawing_document_id;
  IF photo_layer_id IS NULL OR photo_layer_id <> NEW.photo_drawpile_layer_id THEN
    RAISE EXCEPTION 'export bundle PHOTO layer does not match its drawing document';
  END IF;
  IF document_session_ulid IS NULL OR document_session_ulid <> NEW.cut_session_ulid THEN
    RAISE EXCEPTION 'export history index belongs to another Drawpile session';
  END IF;
  IF NEW.background_pixel_sha256 <> document_background_pixel_sha256
     OR NEW.background_blob_sha256 <> document_background_blob_sha256 THEN
    RAISE EXCEPTION 'export bundle background does not match its immutable drawing background';
  END IF;
  IF NEW.observed_admin_description_sha256 <> expected_admin_description_sha256 THEN
    RAISE EXCEPTION 'export verifier observed an unexpected session admin description';
  END IF;
  IF document_freeze_state <> 'FROZEN'
     OR document_lease_job_id <> NEW.export_job_id
     OR document_frozen_cut_session_ulid IS DISTINCT FROM NEW.cut_session_ulid
     OR document_frozen_cut_reset_start_id IS DISTINCT FROM NEW.cut_reset_start_id
     OR document_frozen_cut_history_position IS DISTINCT FROM NEW.cut_history_position THEN
    RAISE EXCEPTION 'drawing is not frozen under this export job and cutoff';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_export_bundle_matches_job
BEFORE INSERT ON rockdev.drawing_export_bundles
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_export_bundle_job();

CREATE TRIGGER rockdev_drawing_export_bundle_immutable
BEFORE UPDATE OR DELETE ON rockdev.drawing_export_bundles
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TABLE rockdev.drawing_export_artifacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bundle_id uuid NOT NULL REFERENCES rockdev.drawing_export_bundles(id) ON DELETE RESTRICT,
  kind rockdev.export_artifact_kind NOT NULL,
  object_key text NOT NULL UNIQUE CHECK (length(object_key) BETWEEN 1 AND 1_000),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size > 0),
  mime_type text NOT NULL CHECK (length(mime_type) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (bundle_id, kind)
);

CREATE TRIGGER rockdev_drawing_export_artifact_immutable
BEFORE UPDATE OR DELETE ON rockdev.drawing_export_artifacts
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TABLE rockdev.drawing_export_line_mappings (
  bundle_id uuid NOT NULL REFERENCES rockdev.drawing_export_bundles(id) ON DELETE RESTRICT,
  line_id uuid NOT NULL REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  semantic_layer_id uuid NOT NULL,
  drawpile_layer_id bigint NOT NULL CHECK (drawpile_layer_id BETWEEN 1 AND 8388607),
  PRIMARY KEY (bundle_id, line_id),
  UNIQUE (bundle_id, semantic_layer_id),
  UNIQUE (bundle_id, drawpile_layer_id)
);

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
      AND line.brush_policy = 'TRUSTED_ROUTE_BRUSH_ONLY'
  ) THEN
    RAISE EXCEPTION 'export line mapping does not match an active registered route layer';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_export_line_mapping_valid
BEFORE INSERT ON rockdev.drawing_export_line_mappings
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_export_line_mapping();
CREATE TRIGGER rockdev_export_line_mapping_immutable
BEFORE UPDATE OR DELETE ON rockdev.drawing_export_line_mappings
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE OR REPLACE FUNCTION rockdev.export_bundle_has_exact_line_mapping(target_bundle_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM rockdev.drawing_export_bundles AS bundle
    JOIN rockdev.drawing_documents AS document ON document.id = bundle.drawing_document_id
    WHERE bundle.id = target_bundle_id
      AND bundle.photo_drawpile_layer_id = document.drawpile_photo_layer_id
      AND bundle.photo_layer_bottom_verified
      AND bundle.active_line_mapping_verified
      AND (
        SELECT count(*)
        FROM rockdev.drawing_export_line_mappings
        WHERE bundle_id = bundle.id
      ) = (
        SELECT count(*)
        FROM rockdev.topo_lines
        WHERE drawing_document_id = bundle.drawing_document_id
          AND state = 'ACTIVE'
          AND drawpile_layer_id IS NOT NULL
      )
      AND NOT EXISTS (
        SELECT 1
        FROM rockdev.topo_lines AS line
        WHERE line.drawing_document_id = bundle.drawing_document_id
          AND line.state = 'ACTIVE'
          AND (
            line.drawpile_layer_id IS NULL
            OR NOT EXISTS (
              SELECT 1
              FROM rockdev.drawing_export_line_mappings AS mapping
              WHERE mapping.bundle_id = bundle.id
                AND mapping.line_id = line.id
                AND mapping.semantic_layer_id = line.semantic_layer_id
                AND mapping.drawpile_layer_id = line.drawpile_layer_id
            )
          )
      )
  );
$$;

CREATE OR REPLACE FUNCTION rockdev.export_bundle_is_promotion_usable(target_bundle_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM rockdev.drawing_export_bundles AS bundle
    JOIN rockdev.drawing_export_jobs AS job ON job.id = bundle.export_job_id
    WHERE bundle.id = target_bundle_id
      AND job.state = 'SUCCEEDED'
      AND bundle.annotation_message_count = 0
      AND bundle.untrusted_put_image_count = 0
      AND bundle.route_brush_policy_verified
      AND bundle.acl_verified
      AND bundle.replay_verified
      AND rockdev.export_bundle_has_exact_line_mapping(bundle.id)
      AND EXISTS (
        SELECT 1 FROM rockdev.drawing_export_artifacts
        WHERE bundle_id = bundle.id AND kind = 'RAW_DPREC'
      )
      AND EXISTS (
        SELECT 1 FROM rockdev.drawing_export_artifacts
        WHERE bundle_id = bundle.id AND kind = 'ACL_FILTERED_DPREC'
      )
      AND EXISTS (
        SELECT 1 FROM rockdev.drawing_export_artifacts
        WHERE bundle_id = bundle.id AND kind = 'DENIED_MESSAGE_AUDIT'
      )
      AND EXISTS (
        SELECT 1 FROM rockdev.drawing_export_artifacts
        WHERE bundle_id = bundle.id AND kind IN ('DPCS', 'ORA', 'PNG')
      )
  );
$$;

DROP FUNCTION rockdev.start_topo(uuid, uuid, text);

CREATE FUNCTION rockdev.start_topo(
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
    'routeLayerPolicy', 'TRUSTED_ROUTE_BRUSH_ONLY',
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

DROP FUNCTION rockdev.soft_delete_protected_photo(uuid, uuid, boolean, text);

CREATE TABLE rockdev.adapter_command_executions (
  idempotency_key text PRIMARY KEY CHECK (length(idempotency_key) BETWEEN 1 AND 255),
  outbox_id bigint NOT NULL UNIQUE REFERENCES rockdev.outbox(id) ON DELETE RESTRICT,
  adapter_key text NOT NULL CHECK (adapter_key ~ '^[a-z0-9][a-z0-9._-]*$'),
  command_topic text NOT NULL CHECK (command_topic ~ '^[a-z0-9][a-z0-9._-]*$'),
  aggregate_id uuid NOT NULL,
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[a-f0-9]{64}$'),
  state rockdev.adapter_execution_state NOT NULL DEFAULT 'PENDING',
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  first_attempted_at timestamptz,
  last_attempted_at timestamptz,
  completed_at timestamptz,
  last_error text,
  result_payload jsonb,
  CHECK (
    (state = 'PENDING' AND attempts = 0 AND first_attempted_at IS NULL AND last_attempted_at IS NULL AND completed_at IS NULL)
    OR (state = 'RUNNING' AND attempts > 0 AND first_attempted_at IS NOT NULL AND last_attempted_at IS NOT NULL AND completed_at IS NULL)
    OR (state = 'SUCCEEDED' AND attempts > 0 AND first_attempted_at IS NOT NULL AND last_attempted_at IS NOT NULL AND completed_at IS NOT NULL AND last_error IS NULL)
    OR (state = 'FAILED' AND attempts > 0 AND first_attempted_at IS NOT NULL AND last_attempted_at IS NOT NULL AND completed_at IS NULL AND last_error IS NOT NULL AND length(btrim(last_error)) > 0)
  )
);

CREATE OR REPLACE FUNCTION rockdev.prevent_adapter_command_identity_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.outbox_id <> OLD.outbox_id
     OR NEW.adapter_key <> OLD.adapter_key
     OR NEW.command_topic <> OLD.command_topic
     OR NEW.aggregate_id <> OLD.aggregate_id
     OR NEW.payload_sha256 <> OLD.payload_sha256 THEN
    RAISE EXCEPTION 'adapter command identity cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_adapter_command_identity_immutable
BEFORE UPDATE ON rockdev.adapter_command_executions
FOR EACH ROW EXECUTE FUNCTION rockdev.prevent_adapter_command_identity_mutation();

ALTER TABLE rockdev.drawing_export_jobs
  ADD CONSTRAINT rockdev_export_cut_assignment_execution_fk
  FOREIGN KEY (cut_assignment_execution_key)
  REFERENCES rockdev.adapter_command_executions(idempotency_key)
  ON DELETE RESTRICT;

CREATE TABLE rockdev.drawing_controlled_resets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drawing_document_id uuid NOT NULL REFERENCES rockdev.drawing_documents(id) ON DELETE RESTRICT,
  predecessor_bundle_id uuid NOT NULL REFERENCES rockdev.drawing_export_bundles(id) ON DELETE RESTRICT,
  predecessor_raw_artifact_id uuid NOT NULL REFERENCES rockdev.drawing_export_artifacts(id) ON DELETE RESTRICT,
  predecessor_session_ulid text NOT NULL
    CHECK (predecessor_session_ulid ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  predecessor_reset_start_id rockdev.drawpile_history_counter NOT NULL,
  predecessor_history_position rockdev.drawpile_history_counter NOT NULL,
  successor_session_ulid text NOT NULL
    CHECK (successor_session_ulid ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  successor_reset_start_id rockdev.drawpile_history_counter NOT NULL,
  successor_history_position rockdev.drawpile_history_counter NOT NULL DEFAULT 0
    CHECK (successor_history_position = 0),
  reset_execution_key text NOT NULL
    REFERENCES rockdev.adapter_command_executions(idempotency_key) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (
    drawing_document_id,
    predecessor_session_ulid,
    predecessor_reset_start_id,
    predecessor_history_position
  ),
  UNIQUE (
    drawing_document_id,
    successor_session_ulid,
    successor_reset_start_id,
    successor_history_position
  ),
  CHECK (
    ROW(predecessor_session_ulid, predecessor_reset_start_id, predecessor_history_position)
    <> ROW(successor_session_ulid, successor_reset_start_id, successor_history_position)
  )
);

CREATE OR REPLACE FUNCTION rockdev.validate_controlled_drawing_reset()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.drawing_export_bundles AS bundle
    JOIN rockdev.drawing_export_artifacts AS raw_artifact
      ON raw_artifact.bundle_id = bundle.id
     AND raw_artifact.kind = 'RAW_DPREC'
    JOIN rockdev.drawing_documents AS document
      ON document.id = bundle.drawing_document_id
    JOIN rockdev.adapter_command_executions AS execution
      ON execution.idempotency_key = NEW.reset_execution_key
    WHERE bundle.id = NEW.predecessor_bundle_id
      AND raw_artifact.id = NEW.predecessor_raw_artifact_id
      AND document.id = NEW.drawing_document_id
      AND document.session_reset_threshold = 0
      AND bundle.cut_session_ulid = NEW.predecessor_session_ulid
      AND bundle.cut_reset_start_id = NEW.predecessor_reset_start_id
      AND bundle.cut_history_position = NEW.predecessor_history_position
      AND bundle.raw_recording_sealed_at IS NOT NULL
      AND execution.adapter_key = 'drawpile'
      AND execution.command_topic = 'drawpile.session.reset'
      AND execution.aggregate_id = NEW.drawing_document_id
      AND execution.state = 'SUCCEEDED'
      AND rockdev.export_bundle_is_promotion_usable(bundle.id)
  ) THEN
    RAISE EXCEPTION 'controlled reset requires a sealed verified predecessor and retained raw history';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_controlled_drawing_reset_valid
BEFORE INSERT ON rockdev.drawing_controlled_resets
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_controlled_drawing_reset();
CREATE TRIGGER rockdev_controlled_drawing_reset_immutable
BEFORE UPDATE OR DELETE ON rockdev.drawing_controlled_resets
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TABLE rockdev.promotion_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES rockdev.development_sites(id) ON DELETE RESTRICT,
  site_aggregate_revision bigint NOT NULL CHECK (site_aggregate_revision > 0),
  canonical_payload jsonb NOT NULL,
  payload_sha256 text NOT NULL UNIQUE CHECK (payload_sha256 ~ '^[a-f0-9]{64}$'),
  created_by uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  visibility catalog.visibility NOT NULL,
  created_state rockdev.promotion_state NOT NULL DEFAULT 'READY_FOR_REVIEW'
    CHECK (created_state = 'READY_FOR_REVIEW'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (site_id, site_aggregate_revision, visibility)
);

CREATE TRIGGER rockdev_promotion_snapshot_immutable
BEFORE UPDATE OR DELETE ON rockdev.promotion_snapshots
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TABLE rockdev.promotion_snapshot_blobs (
  snapshot_id uuid NOT NULL REFERENCES rockdev.promotion_snapshots(id) ON DELETE RESTRICT,
  blob_id uuid NOT NULL REFERENCES rockdev.media_blobs(id) ON DELETE RESTRICT,
  PRIMARY KEY (snapshot_id, blob_id)
);

CREATE TABLE rockdev.promotion_snapshot_exports (
  snapshot_id uuid NOT NULL REFERENCES rockdev.promotion_snapshots(id) ON DELETE RESTRICT,
  drawing_export_bundle_id uuid NOT NULL REFERENCES rockdev.drawing_export_bundles(id) ON DELETE RESTRICT,
  PRIMARY KEY (snapshot_id, drawing_export_bundle_id)
);

ALTER TABLE rockdev.catalog_submissions
  DROP CONSTRAINT catalog_submissions_proposal_id_fkey,
  DROP CONSTRAINT catalog_submissions_site_id_submitted_site_version_key,
  ADD COLUMN snapshot_id uuid NOT NULL REFERENCES rockdev.promotion_snapshots(id) ON DELETE RESTRICT,
  DROP COLUMN site_id,
  DROP COLUMN submitted_site_version,
  ADD CONSTRAINT rockdev_catalog_submission_snapshot_unique UNIQUE (snapshot_id);

COMMENT ON COLUMN rockdev.catalog_submissions.proposal_id IS
  'Opaque Catalog API result; intentionally has no cross-schema foreign key.';

CREATE TABLE rockdev.promotion_state_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  snapshot_id uuid NOT NULL REFERENCES rockdev.promotion_snapshots(id) ON DELETE RESTRICT,
  from_state rockdev.promotion_state,
  to_state rockdev.promotion_state NOT NULL,
  catalog_proposal_id uuid,
  reason text,
  actor_user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (
    (from_state IS NULL AND to_state = 'READY_FOR_REVIEW')
    OR
    (from_state = 'READY_FOR_REVIEW' AND to_state = 'SUBMITTED')
    OR
    (from_state = 'SUBMITTED' AND to_state IN ('CHANGES_REQUESTED', 'PUBLISHED'))
    OR
    (from_state = 'CHANGES_REQUESTED' AND to_state = 'SUBMITTED')
  ),
  CHECK (
    (to_state = 'READY_FOR_REVIEW' AND catalog_proposal_id IS NULL)
    OR
    (to_state IN ('SUBMITTED', 'CHANGES_REQUESTED', 'PUBLISHED') AND catalog_proposal_id IS NOT NULL)
  )
);

CREATE TABLE rockdev.media_purge_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  blob_id uuid NOT NULL REFERENCES rockdev.media_blobs(id) ON DELETE RESTRICT,
  state rockdev.media_purge_state NOT NULL DEFAULT 'PENDING',
  not_before timestamptz NOT NULL,
  requested_by uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2_000),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivered_at timestamptz,
  cancelled_at timestamptz,
  CHECK (not_before > requested_at),
  CHECK (
    (state = 'PENDING' AND delivered_at IS NULL AND cancelled_at IS NULL)
    OR (state = 'DELIVERED' AND delivered_at IS NOT NULL AND cancelled_at IS NULL)
    OR (state = 'CANCELLED' AND delivered_at IS NULL AND cancelled_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX rockdev_media_purge_pending_blob_unique
ON rockdev.media_purge_requests (blob_id)
WHERE state = 'PENDING';

CREATE OR REPLACE FUNCTION rockdev.media_blob_is_purgeable(target_blob_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT NOT EXISTS (
    SELECT 1
    FROM rockdev.protected_photos
    WHERE blob_id = target_blob_id AND deleted_at IS NULL
  )
  AND NOT EXISTS (
    SELECT 1
    FROM rockdev.drawing_documents AS document
    JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
    WHERE photo.blob_id = target_blob_id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM rockdev.promotion_snapshot_blobs
    WHERE blob_id = target_blob_id
  );
$$;

CREATE OR REPLACE FUNCTION rockdev.schedule_media_blob_purge(
  target_blob_id uuid,
  actor_user_id uuid,
  reason text,
  retention_interval interval DEFAULT interval '30 days'
)
RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
  request_id uuid;
  purge_after timestamptz;
BEGIN
  IF reason IS NULL OR length(btrim(reason)) = 0 THEN
    RAISE EXCEPTION 'purge reason is required';
  END IF;
  IF retention_interval < interval '1 day' THEN
    RAISE EXCEPTION 'media purge retention must be at least one day';
  END IF;

  PERFORM 1 FROM rockdev.media_blobs WHERE id = target_blob_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'media blob not found';
  END IF;
  IF NOT rockdev.media_blob_is_purgeable(target_blob_id) THEN
    RAISE EXCEPTION 'media blob is still referenced';
  END IF;

  SELECT id INTO request_id
  FROM rockdev.media_purge_requests
  WHERE blob_id = target_blob_id AND state = 'PENDING';
  IF request_id IS NOT NULL THEN
    RETURN request_id;
  END IF;

  request_id := gen_random_uuid();
  purge_after := clock_timestamp() + retention_interval;
  INSERT INTO rockdev.media_purge_requests (
    id, blob_id, not_before, requested_by, reason
  ) VALUES (
    request_id, target_blob_id, purge_after, actor_user_id, reason
  );
  INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
  VALUES (
    'rockdev.media.purge.requested',
    request_id,
    jsonb_build_object(
      'purgeRequestId', request_id,
      'blobId', target_blob_id,
      'notBefore', purge_after
    )
  );
  RETURN request_id;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.bump_site_aggregate_revision(target_site_id uuid)
RETURNS void
LANGUAGE sql
AS $$
  UPDATE rockdev.development_sites
  SET aggregate_revision = aggregate_revision + 1
  WHERE id = target_site_id;
$$;

CREATE OR REPLACE FUNCTION rockdev.bump_site_for_child_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  target_site_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'scouting_visits' THEN
    target_site_id := NEW.site_id;
  ELSIF TG_TABLE_NAME = 'boulders' THEN
    target_site_id := NEW.site_id;
  ELSIF TG_TABLE_NAME = 'photo_submissions' THEN
    SELECT site_id INTO target_site_id FROM rockdev.boulders WHERE id = NEW.boulder_id;
  ELSIF TG_TABLE_NAME = 'protected_photos' THEN
    SELECT boulder.site_id INTO target_site_id
    FROM rockdev.photo_submissions AS submission
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE submission.id = NEW.submission_id;
  ELSIF TG_TABLE_NAME = 'drawing_documents' THEN
    SELECT boulder.site_id INTO target_site_id
    FROM rockdev.protected_photos AS photo
    JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE photo.id = NEW.photo_id;
  ELSIF TG_TABLE_NAME = 'topo_lines' THEN
    SELECT boulder.site_id INTO target_site_id
    FROM rockdev.drawing_documents AS document
    JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
    JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE document.id = NEW.drawing_document_id;
  ELSIF TG_TABLE_NAME = 'drawing_export_jobs' THEN
    SELECT boulder.site_id INTO target_site_id
    FROM rockdev.drawing_documents AS document
    JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
    JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE document.id = NEW.drawing_document_id;
  ELSIF TG_TABLE_NAME = 'drawing_export_bundles' THEN
    SELECT boulder.site_id INTO target_site_id
    FROM rockdev.drawing_documents AS document
    JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
    JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE document.id = NEW.drawing_document_id;
  ELSIF TG_TABLE_NAME = 'drawing_export_artifacts' THEN
    SELECT boulder.site_id INTO target_site_id
    FROM rockdev.drawing_export_bundles AS bundle
    JOIN rockdev.drawing_documents AS document ON document.id = bundle.drawing_document_id
    JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
    JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE bundle.id = NEW.bundle_id;
  ELSIF TG_TABLE_NAME = 'drawing_export_line_mappings' THEN
    SELECT boulder.site_id INTO target_site_id
    FROM rockdev.drawing_export_bundles AS bundle
    JOIN rockdev.drawing_documents AS document ON document.id = bundle.drawing_document_id
    JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
    JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE bundle.id = NEW.bundle_id;
  ELSIF TG_TABLE_NAME = 'drawing_controlled_resets' THEN
    SELECT boulder.site_id INTO target_site_id
    FROM rockdev.drawing_documents AS document
    JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
    JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE document.id = NEW.drawing_document_id;
  ELSE
    RAISE EXCEPTION 'unsupported aggregate child table %', TG_TABLE_NAME;
  END IF;

  PERFORM rockdev.bump_site_aggregate_revision(target_site_id);
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_visit_bumps_site_revision
AFTER INSERT OR UPDATE ON rockdev.scouting_visits
FOR EACH ROW EXECUTE FUNCTION rockdev.bump_site_for_child_change();
CREATE TRIGGER rockdev_boulder_bumps_site_revision
AFTER INSERT OR UPDATE ON rockdev.boulders
FOR EACH ROW EXECUTE FUNCTION rockdev.bump_site_for_child_change();
CREATE TRIGGER rockdev_photo_submission_bumps_site_revision
AFTER INSERT OR UPDATE ON rockdev.photo_submissions
FOR EACH ROW EXECUTE FUNCTION rockdev.bump_site_for_child_change();
CREATE TRIGGER rockdev_protected_photo_bumps_site_revision
AFTER INSERT OR UPDATE ON rockdev.protected_photos
FOR EACH ROW EXECUTE FUNCTION rockdev.bump_site_for_child_change();
CREATE TRIGGER rockdev_drawing_document_bumps_site_revision
AFTER INSERT OR UPDATE ON rockdev.drawing_documents
FOR EACH ROW EXECUTE FUNCTION rockdev.bump_site_for_child_change();
CREATE TRIGGER rockdev_topo_line_bumps_site_revision
AFTER INSERT OR UPDATE ON rockdev.topo_lines
FOR EACH ROW EXECUTE FUNCTION rockdev.bump_site_for_child_change();
CREATE TRIGGER rockdev_drawing_export_job_bumps_site_revision
AFTER INSERT OR UPDATE ON rockdev.drawing_export_jobs
FOR EACH ROW EXECUTE FUNCTION rockdev.bump_site_for_child_change();
CREATE TRIGGER rockdev_drawing_export_bundle_bumps_site_revision
AFTER INSERT ON rockdev.drawing_export_bundles
FOR EACH ROW EXECUTE FUNCTION rockdev.bump_site_for_child_change();
CREATE TRIGGER rockdev_drawing_export_artifact_bumps_site_revision
AFTER INSERT ON rockdev.drawing_export_artifacts
FOR EACH ROW EXECUTE FUNCTION rockdev.bump_site_for_child_change();
CREATE TRIGGER rockdev_drawing_export_line_mapping_bumps_site_revision
AFTER INSERT ON rockdev.drawing_export_line_mappings
FOR EACH ROW EXECUTE FUNCTION rockdev.bump_site_for_child_change();
CREATE TRIGGER rockdev_drawing_controlled_reset_bumps_site_revision
AFTER INSERT ON rockdev.drawing_controlled_resets
FOR EACH ROW EXECUTE FUNCTION rockdev.bump_site_for_child_change();

CREATE OR REPLACE FUNCTION rockdev.bump_sites_for_area_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  WITH RECURSIVE descendants AS (
    SELECT NEW.id
    UNION ALL
    SELECT area.id
    FROM rockdev.areas AS area
    JOIN descendants ON area.parent_id = descendants.id
  )
  UPDATE rockdev.development_sites
  SET aggregate_revision = aggregate_revision + 1
  WHERE area_id IN (SELECT id FROM descendants);
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_area_bumps_site_revisions
AFTER UPDATE ON rockdev.areas
FOR EACH ROW EXECUTE FUNCTION rockdev.bump_sites_for_area_change();

CREATE OR REPLACE FUNCTION rockdev.bump_site_for_site_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.aggregate_revision <> OLD.aggregate_revision
     AND NEW.aggregate_revision <> OLD.aggregate_revision + 1 THEN
    RAISE EXCEPTION 'site aggregate revision can advance by exactly one';
  END IF;

  IF NEW.area_id IS DISTINCT FROM OLD.area_id
     OR NEW.name IS DISTINCT FROM OLD.name
     OR NEW.location IS DISTINCT FROM OLD.location
     OR NEW.current_state IS DISTINCT FROM OLD.current_state
     OR NEW.current_state_version IS DISTINCT FROM OLD.current_state_version
     OR NEW.current_potential IS DISTINCT FROM OLD.current_potential
     OR NEW.source_feature_id IS DISTINCT FROM OLD.source_feature_id
     OR NEW.source_project_id IS DISTINCT FROM OLD.source_project_id
     OR NEW.current_source_version IS DISTINCT FROM OLD.current_source_version
     OR NEW.archived_at IS DISTINCT FROM OLD.archived_at
     OR NEW.archived_by IS DISTINCT FROM OLD.archived_by
     OR NEW.archive_reason IS DISTINCT FROM OLD.archive_reason THEN
    NEW.aggregate_revision := OLD.aggregate_revision + 1;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_site_change_bumps_revision
BEFORE UPDATE ON rockdev.development_sites
FOR EACH ROW EXECUTE FUNCTION rockdev.bump_site_for_site_change();

CREATE OR REPLACE FUNCTION rockdev.reject_accepted_record_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% records are archived, never deleted', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER rockdev_area_no_delete
BEFORE DELETE ON rockdev.areas
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_accepted_record_delete();
CREATE TRIGGER rockdev_site_no_delete
BEFORE DELETE ON rockdev.development_sites
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_accepted_record_delete();
CREATE TRIGGER rockdev_visit_no_delete
BEFORE DELETE ON rockdev.scouting_visits
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_accepted_record_delete();
CREATE TRIGGER rockdev_boulder_no_delete
BEFORE DELETE ON rockdev.boulders
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_accepted_record_delete();
CREATE TRIGGER rockdev_photo_submission_no_delete
BEFORE DELETE ON rockdev.photo_submissions
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_accepted_record_delete();
CREATE TRIGGER rockdev_protected_photo_no_delete
BEFORE DELETE ON rockdev.protected_photos
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_accepted_record_delete();
CREATE TRIGGER rockdev_drawing_document_no_delete
BEFORE DELETE ON rockdev.drawing_documents
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_accepted_record_delete();
CREATE TRIGGER rockdev_topo_line_no_delete
BEFORE DELETE ON rockdev.topo_lines
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_accepted_record_delete();
CREATE TRIGGER rockdev_media_blob_no_delete
BEFORE DELETE ON rockdev.media_blobs
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_accepted_record_delete();
