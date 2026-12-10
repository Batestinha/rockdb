-- One durable notice per committed visibility-relevant entry revision. The
-- outbox contains references only. The reader authorizes the current entry.
CREATE TABLE community.workspace_ascent_outbox (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  entry_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  entry_version integer NOT NULL,
  change text NOT NULL CHECK (change IN ('logged', 'updated', 'withdrawn')),
  visibility text NOT NULL CHECK (visibility IN ('PUBLIC', 'MEMBERS', 'PRIVATE')),
  completion text NOT NULL CHECK (completion IN ('COMPLETE', 'PARTIAL')),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  claim_id uuid,
  attempts integer NOT NULL DEFAULT 0
);
CREATE INDEX workspace_ascent_ready ON community.workspace_ascent_outbox (available_at, sequence);
CREATE INDEX workspace_ascent_entry_sequence ON community.workspace_ascent_outbox (entry_id, sequence);

CREATE FUNCTION community.queue_workspace_ascent() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  was_shared boolean := false;
  is_shared boolean := NEW.kind = 'ASCENT' AND NEW.deleted_at IS NULL AND NEW.visibility <> 'PRIVATE';
  change_kind text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    was_shared := OLD.kind = 'ASCENT' AND OLD.deleted_at IS NULL AND OLD.visibility <> 'PRIVATE';
    IF NEW.version = OLD.version AND NEW.deleted_at IS NOT DISTINCT FROM OLD.deleted_at THEN
      RETURN NULL;
    END IF;
  END IF;
  IF NOT was_shared AND NOT is_shared THEN RETURN NULL; END IF;
  change_kind := CASE WHEN NOT is_shared THEN 'withdrawn' WHEN was_shared THEN 'updated' ELSE 'logged' END;
  INSERT INTO community.workspace_ascent_outbox (entry_id, owner_id, entry_version, change, visibility, completion)
    VALUES (NEW.id, NEW.owner_id, NEW.version, change_kind, NEW.visibility, coalesce(NEW.roped_log->>'completion','COMPLETE'));
  RETURN NULL;
END;
$$;
CREATE TRIGGER workspace_ascent_notice AFTER INSERT OR UPDATE OF version, deleted_at
  ON community.logbook_entries FOR EACH ROW EXECUTE FUNCTION community.queue_workspace_ascent();
GRANT SELECT, INSERT, UPDATE, DELETE ON community.workspace_ascent_outbox TO rockdb_api_write;
GRANT USAGE ON SEQUENCE community.workspace_ascent_outbox_sequence_seq TO rockdb_api_write;
CREATE INDEX logbook_owner_page ON community.logbook_entries (owner_id, climbed_on DESC, created_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX logbook_climb_page ON community.logbook_entries (climb_id, climbed_on DESC, created_at DESC, id DESC) WHERE deleted_at IS NULL;
