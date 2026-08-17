BEGIN;

CREATE TYPE rockdev.site_source_kind AS ENUM ('MERGIN', 'DIRECT');
CREATE TYPE rockdev.site_action_kind AS ENUM ('SITE_CREATED', 'STATE_TRANSITION');

ALTER TABLE rockdev.development_sites
  ADD COLUMN source_kind rockdev.site_source_kind NOT NULL DEFAULT 'MERGIN';
ALTER TABLE rockdev.development_sites
  ALTER COLUMN source_kind DROP DEFAULT,
  ALTER COLUMN source_project_id DROP NOT NULL,
  ALTER COLUMN source_feature_id DROP NOT NULL,
  ALTER COLUMN current_source_version DROP NOT NULL,
  ADD CONSTRAINT rockdev_site_source_shape CHECK (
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

CREATE TABLE rockdev.site_actions (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  action_kind rockdev.site_action_kind NOT NULL,
  target_site_id uuid NOT NULL REFERENCES rockdev.development_sites(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  response_snapshot jsonb NOT NULL CHECK (jsonb_typeof(response_snapshot) = 'object'),
  from_state rockdev.site_state,
  to_state rockdev.site_state NOT NULL,
  potential smallint,
  transition_reason text,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (actor_user_id, mutation_id),
  CHECK (
    (to_state = 'SCOUTED' AND potential IS NOT NULL AND potential BETWEEN 1 AND 3)
    OR (to_state <> 'SCOUTED' AND potential IS NULL)
  ),
  CHECK (
    (
      action_kind = 'SITE_CREATED'
      AND from_state IS NULL
      AND to_state = 'POTENTIAL_UNVISITED'
      AND transition_reason IS NULL
    )
    OR
    (
      action_kind = 'STATE_TRANSITION'
      AND from_state IS NOT NULL
      AND from_state <> to_state
      AND transition_reason IS NOT NULL
      AND length(btrim(transition_reason)) BETWEEN 1 AND 2000
    )
  )
);

CREATE INDEX rockdev_site_actions_target_idx
ON rockdev.site_actions (target_site_id, recorded_at DESC);

CREATE TRIGGER rockdev_site_action_immutable
BEFORE UPDATE OR DELETE ON rockdev.site_actions
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TRIGGER rockdev_site_action_reject_truncate
BEFORE TRUNCATE ON rockdev.site_actions
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

ALTER TABLE rockdev.site_state_events
  ALTER COLUMN intake_batch_id DROP NOT NULL,
  ADD COLUMN direct_action_id uuid UNIQUE
    REFERENCES rockdev.site_actions(id) ON DELETE RESTRICT,
  ADD CONSTRAINT rockdev_site_state_event_source_check CHECK (
    (intake_batch_id IS NOT NULL AND direct_action_id IS NULL)
    OR (intake_batch_id IS NULL AND direct_action_id IS NOT NULL)
  );

ALTER TABLE rockdev.scouting_visits
  ALTER COLUMN source_project_id DROP NOT NULL,
  ALTER COLUMN source_feature_id DROP NOT NULL,
  ALTER COLUMN source_version DROP NOT NULL,
  ALTER COLUMN intake_batch_id DROP NOT NULL,
  ADD COLUMN direct_action_id uuid UNIQUE
    REFERENCES rockdev.site_actions(id) ON DELETE RESTRICT,
  ADD CONSTRAINT rockdev_scouting_visit_source_check CHECK (
    (
      intake_batch_id IS NOT NULL
      AND direct_action_id IS NULL
      AND source_project_id IS NOT NULL
      AND source_feature_id IS NOT NULL
      AND source_version IS NOT NULL
    )
    OR
    (
      intake_batch_id IS NULL
      AND direct_action_id IS NOT NULL
      AND source_project_id IS NULL
      AND source_feature_id IS NULL
      AND source_version IS NULL
    )
  );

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
     OR NEW.source_kind IS DISTINCT FROM OLD.source_kind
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

CREATE OR REPLACE FUNCTION rockdev.reject_boulder_work_on_busted_site()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM rockdev.development_sites AS site
    WHERE site.id = NEW.site_id
      AND site.current_state = 'BUSTED'
  ) THEN
    RAISE EXCEPTION 'busted site cannot accept new boulders';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_boulder_insert_rejects_busted_site
BEFORE INSERT ON rockdev.boulders
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_boulder_work_on_busted_site();

CREATE TRIGGER rockdev_boulder_move_rejects_busted_site
BEFORE UPDATE OF site_id ON rockdev.boulders
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_boulder_work_on_busted_site();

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
      AND site.current_state = 'BUSTED'
  ) THEN
    RAISE EXCEPTION 'busted site cannot accept new photos';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_upload_intent_insert_rejects_busted_site
BEFORE INSERT ON rockdev.photo_upload_intents
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_media_work_on_busted_site();

CREATE TRIGGER rockdev_upload_intent_move_rejects_busted_site
BEFORE UPDATE OF boulder_id ON rockdev.photo_upload_intents
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_media_work_on_busted_site();

CREATE TRIGGER rockdev_photo_submission_insert_rejects_busted_site
BEFORE INSERT ON rockdev.photo_submissions
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_media_work_on_busted_site();

CREATE TRIGGER rockdev_photo_submission_move_rejects_busted_site
BEFORE UPDATE OF boulder_id ON rockdev.photo_submissions
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_media_work_on_busted_site();

COMMIT;
