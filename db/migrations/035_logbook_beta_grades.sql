-- Personal logbooks, entry videos, official beta and community grades.
-- Account data is keyed by the opaque Platform user ID; it never changes
-- catalog facts. The displayed grade is a derived RockDB value with its source.
CREATE SCHEMA community;
GRANT USAGE ON SCHEMA community TO rockdb_api_read,rockdb_api_write,rockdb_reconciliation;

CREATE FUNCTION community.visibility_rank(value text) RETURNS integer LANGUAGE sql IMMUTABLE AS
$$ SELECT CASE value WHEN 'PRIVATE' THEN 0 WHEN 'MEMBERS' THEN 1 WHEN 'PUBLIC' THEN 2 END $$;

-- The climb a row was logged against stays as submitted (climb_ref); climb_id
-- is the canonical explorer identity at write time. Reads also follow the
-- source-binding alias, so a later Rockdev binding keeps every entry.
CREATE TABLE community.logbook_entries (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL,
  climb_ref text NOT NULL CHECK (length(climb_ref) BETWEEN 1 AND 1000),
  climb_id text NOT NULL CHECK (length(climb_id) BETWEEN 1 AND 1000),
  climb_name text NOT NULL CHECK (length(climb_name) BETWEEN 1 AND 500),
  climb_path text[] NOT NULL DEFAULT '{}',
  kind text NOT NULL CHECK (kind IN ('ASCENT','ATTEMPT','BETA_DEMO')),
  style text CHECK (style IN ('ONSIGHT','FLASH','REDPOINT','PINKPOINT','REPEAT','TOPROPE','SEND')),
  climbed_on date NOT NULL,
  attempts integer CHECK (attempts BETWEEN 1 AND 999),
  high_point text CHECK (length(high_point) <= 200),
  suggested_grade text CHECK (length(suggested_grade) BETWEEN 1 AND 20),
  grade_feel text CHECK (grade_feel IN ('SOFT','FAIR','HARD')),
  stars smallint CHECK (stars BETWEEN 0 AND 3),
  comment text NOT NULL DEFAULT '' CHECK (length(comment) <= 2000),
  tags text[] NOT NULL DEFAULT '{}' CHECK (tags <@ ARRAY['HEIGHT_DEPENDENT','REACHY','CONDITION_DEPENDENT','BETA_DEPENDENT']),
  visibility text NOT NULL CHECK (visibility IN ('PRIVATE','MEMBERS','PUBLIC')),
  count_private_vote boolean NOT NULL DEFAULT false,
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[a-f0-9]{64}$'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  vote_ignored_at timestamptz, vote_ignored_by uuid, vote_ignored_reason text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted_at timestamptz, quarantine_after timestamptz, purged_at timestamptz,
  CHECK ((deleted_at IS NULL) = (quarantine_after IS NULL)),
  CHECK (kind = 'ASCENT' OR (style IS NULL AND suggested_grade IS NULL AND grade_feel IS NULL AND stars IS NULL)),
  CHECK (kind <> 'ASCENT' OR style IS NOT NULL),
  CHECK (kind = 'ATTEMPT' OR high_point IS NULL),
  CHECK ((vote_ignored_at IS NULL) = (vote_ignored_by IS NULL) AND (vote_ignored_at IS NULL) = (vote_ignored_reason IS NULL))
);
CREATE INDEX logbook_entries_owner ON community.logbook_entries (owner_id, climbed_on DESC, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX logbook_entries_climb ON community.logbook_entries (climb_id, kind, climbed_on DESC) WHERE deleted_at IS NULL;

CREATE TABLE community.entry_videos (
  id uuid PRIMARY KEY,
  entry_id uuid NOT NULL REFERENCES community.logbook_entries(id),
  owner_id uuid NOT NULL,
  visibility text NOT NULL CHECK (visibility IN ('PRIVATE','MEMBERS','PUBLIC')),
  -- Uploader consent to be chosen as the official RockDB beta.
  featurable boolean NOT NULL DEFAULT false,
  state text NOT NULL CHECK (state IN ('UPLOADING','PROCESSING','READY','FAILED')),
  declared_bytes bigint NOT NULL CHECK (declared_bytes BETWEEN 1 AND 1073741824),
  declared_mime text NOT NULL CHECK (declared_mime ~ '^video/[a-z0-9.+-]{1,60}$'),
  video_sha256 text CHECK (video_sha256 ~ '^[a-f0-9]{64}$'), video_bytes bigint CHECK (video_bytes > 0),
  poster_sha256 text CHECK (poster_sha256 ~ '^[a-f0-9]{64}$'), poster_bytes bigint CHECK (poster_bytes > 0),
  width integer CHECK (width BETWEEN 1 AND 8192), height integer CHECK (height BETWEEN 1 AND 8192),
  duration_ms integer CHECK (duration_ms BETWEEN 1 AND 600000),
  error text CHECK (length(error) <= 300),
  hidden_at timestamptz, hidden_by uuid, hidden_reason text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ready_at timestamptz,
  deleted_at timestamptz, quarantine_after timestamptz, purged_at timestamptz,
  CHECK ((deleted_at IS NULL) = (quarantine_after IS NULL)),
  CHECK ((hidden_at IS NULL) = (hidden_by IS NULL) AND (hidden_at IS NULL) = (hidden_reason IS NULL)),
  CHECK (state <> 'READY' OR (video_sha256 IS NOT NULL AND poster_sha256 IS NOT NULL AND duration_ms IS NOT NULL AND width IS NOT NULL AND height IS NOT NULL))
);
CREATE INDEX entry_videos_entry ON community.entry_videos (entry_id) WHERE deleted_at IS NULL;
CREATE INDEX entry_videos_owner ON community.entry_videos (owner_id, state) WHERE deleted_at IS NULL;
CREATE INDEX entry_videos_processing ON community.entry_videos (updated_at) WHERE state = 'PROCESSING' AND deleted_at IS NULL;

-- A video is never visible more widely than the entry it belongs to.
CREATE FUNCTION community.guard_video_visibility() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE entry_visibility text;
BEGIN
  SELECT visibility INTO entry_visibility FROM community.logbook_entries WHERE id = NEW.entry_id;
  IF community.visibility_rank(NEW.visibility) > community.visibility_rank(entry_visibility) THEN
    RAISE EXCEPTION 'Video visibility exceeds its logbook entry' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.entry_id, NEW.owner_id, NEW.created_at) IS DISTINCT FROM (OLD.entry_id, OLD.owner_id, OLD.created_at) THEN
    RAISE EXCEPTION 'Video ownership is immutable' USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END; $$;
CREATE TRIGGER entry_videos_visibility BEFORE INSERT OR UPDATE ON community.entry_videos
  FOR EACH ROW EXECUTE FUNCTION community.guard_video_visibility();

CREATE FUNCTION community.guard_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.owner_id, NEW.climb_ref, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.owner_id, OLD.climb_ref, OLD.created_at) THEN
    RAISE EXCEPTION 'Logbook entry identity is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER logbook_entries_identity BEFORE UPDATE ON community.logbook_entries
  FOR EACH ROW EXECUTE FUNCTION community.guard_entry();

CREATE TABLE community.video_reports (
  id uuid PRIMARY KEY,
  video_id uuid NOT NULL REFERENCES community.entry_videos(id),
  reporter_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 3 AND 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at timestamptz, resolved_by uuid, resolution text CHECK (resolution IN ('HIDDEN','DISMISSED','REMOVED_BY_OWNER')),
  UNIQUE (video_id, reporter_id)
);
CREATE INDEX video_reports_open ON community.video_reports (created_at) WHERE resolved_at IS NULL;

-- Official RockDB beta: an append-only pointer to one community video per climb.
CREATE TABLE community.official_beta_selections (
  id uuid PRIMARY KEY,
  climb_id text NOT NULL CHECK (length(climb_id) BETWEEN 1 AND 1000),
  video_id uuid REFERENCES community.entry_videos(id),
  revision integer NOT NULL CHECK (revision > 0),
  supersedes uuid REFERENCES community.official_beta_selections(id),
  selected_by uuid,
  actor_service text CHECK (actor_service ~ '^[a-z][a-z0-9._-]{0,119}$'),
  reason text CHECK (length(reason) <= 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (climb_id, revision),
  CHECK ((selected_by IS NULL) <> (actor_service IS NULL)),
  CHECK ((revision = 1) = (supersedes IS NULL))
);
CREATE INDEX official_beta_video ON community.official_beta_selections (video_id) WHERE video_id IS NOT NULL;

-- Curator controls on the displayed grade: lock, unlock, reset after a change.
CREATE TABLE community.grade_controls (
  id uuid PRIMARY KEY,
  climb_id text NOT NULL CHECK (length(climb_id) BETWEEN 1 AND 1000),
  action text NOT NULL CHECK (action IN ('LOCK','UNLOCK','RESET')),
  grade text CHECK (length(grade) BETWEEN 1 AND 20),
  effective_on date,
  actor_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 3 AND 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((action = 'RESET') = (effective_on IS NOT NULL)),
  CHECK (action = 'LOCK' OR grade IS NULL)
);
CREATE INDEX grade_controls_climb ON community.grade_controls (climb_id, created_at DESC);

-- Current displayed grade per canonical climb. Read by every explorer query.
CREATE TABLE community.displayed_grades (
  climb_id text PRIMARY KEY CHECK (length(climb_id) BETWEEN 1 AND 1000),
  scale text CHECK (scale IN ('FONT','FRENCH')),
  grade text,
  source text NOT NULL CHECK (source IN ('CONSENSUS','OFFICIAL','LOCKED','NONE')),
  official_grade text,
  vote_count integer NOT NULL CHECK (vote_count >= 0),
  distribution jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(distribution) = 'object'),
  feel jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(feel) = 'object'),
  tags jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(tags) = 'object'),
  pending_grade text, pending_since timestamptz, pending_votes integer,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((pending_grade IS NULL) = (pending_since IS NULL) AND (pending_grade IS NULL) = (pending_votes IS NULL))
);

CREATE TABLE community.displayed_grade_revisions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  climb_id text NOT NULL,
  previous_grade text, grade text,
  source text NOT NULL CHECK (source IN ('CONSENSUS','OFFICIAL','LOCKED','NONE')),
  vote_count integer NOT NULL,
  reason text NOT NULL CHECK (reason IN ('CONSENSUS','LOCK','UNLOCK','RESET','FALLBACK','OFFICIAL_CHANGED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX displayed_grade_revisions_climb ON community.displayed_grade_revisions (climb_id, created_at DESC);

CREATE TRIGGER official_beta_immutable BEFORE UPDATE OR DELETE ON community.official_beta_selections
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER grade_controls_immutable BEFORE UPDATE OR DELETE ON community.grade_controls
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER displayed_grade_revisions_immutable BEFORE UPDATE OR DELETE ON community.displayed_grade_revisions
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER community_append_only_no_truncate BEFORE TRUNCATE ON community.official_beta_selections
  FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();

-- Retention: after the 30-day quarantine, remove personal text and return the
-- media hashes that no live video references, so the media service can delete
-- them. Audit events stay.
CREATE FUNCTION community.reconcile_retention() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE target record; entries integer := 0; hashes text[] := '{}';
BEGIN
  FOR target IN SELECT * FROM community.entry_videos WHERE deleted_at IS NOT NULL AND quarantine_after <= clock_timestamp() AND purged_at IS NULL
    ORDER BY quarantine_after LIMIT 50 FOR UPDATE SKIP LOCKED LOOP
    INSERT INTO audit.events(actor_service,action,target_type,target_id,detail) VALUES('rockdb.community-retention','community.video.purged','community.entry-video',target.id::text,
      jsonb_build_object('video',target.video_sha256,'poster',target.poster_sha256,'requestedAt',target.deleted_at));
    UPDATE community.entry_videos SET purged_at = clock_timestamp() WHERE id = target.id;
    hashes := hashes || ARRAY_REMOVE(ARRAY[target.video_sha256, target.poster_sha256], NULL);
  END LOOP;
  FOR target IN SELECT * FROM community.logbook_entries WHERE deleted_at IS NOT NULL AND quarantine_after <= clock_timestamp() AND purged_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM community.entry_videos v WHERE v.entry_id = logbook_entries.id AND v.purged_at IS NULL)
    ORDER BY quarantine_after LIMIT 200 FOR UPDATE SKIP LOCKED LOOP
    INSERT INTO audit.events(actor_service,action,target_type,target_id,detail) VALUES('rockdb.community-retention','community.entry.purged','community.logbook-entry',target.id::text,
      jsonb_build_object('requestedAt',target.deleted_at));
    UPDATE community.logbook_entries SET purged_at = clock_timestamp(), comment = '', high_point = NULL WHERE id = target.id;
    entries := entries + 1;
  END LOOP;
  RETURN jsonb_build_object('entries', entries, 'unreferencedMedia', coalesce((
    SELECT jsonb_agg(DISTINCT h) FROM unnest(hashes) h
    WHERE NOT EXISTS (SELECT 1 FROM community.entry_videos v WHERE v.purged_at IS NULL AND (v.video_sha256 = h OR v.poster_sha256 = h))), '[]'::jsonb));
END; $$;
REVOKE ALL ON FUNCTION community.reconcile_retention() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION community.reconcile_retention() TO rockdb_api_write, rockdb_reconciliation;

GRANT SELECT ON ALL TABLES IN SCHEMA community TO rockdb_api_read, rockdb_reconciliation;
GRANT SELECT, INSERT, UPDATE ON community.logbook_entries, community.entry_videos, community.video_reports, community.displayed_grades TO rockdb_api_write;
GRANT SELECT, INSERT ON community.official_beta_selections, community.grade_controls, community.displayed_grade_revisions TO rockdb_api_write;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA community TO rockdb_api_write;
GRANT EXECUTE ON FUNCTION community.visibility_rank(text) TO rockdb_api_read, rockdb_api_write, rockdb_reconciliation;
