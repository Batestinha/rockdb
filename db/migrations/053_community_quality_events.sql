-- Ratings are opinions about climbs, separate from grade votes and catalog facts.
ALTER TABLE community.logbook_entries ADD COLUMN count_private_quality_vote boolean NOT NULL DEFAULT false;
CREATE TABLE community.quality_opinions (
  entry_id uuid PRIMARY KEY, owner_id uuid NOT NULL, climb_id text NOT NULL,
  climbed_on date NOT NULL, stars smallint CHECK(stars BETWEEN 0 AND 3),
  visibility text NOT NULL CHECK(visibility IN('PRIVATE','MEMBERS','PUBLIC')),
  private_consent boolean NOT NULL DEFAULT false, withdrawn boolean NOT NULL DEFAULT false,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Retain withdrawals so deleting the current opinion cannot resurrect an older one.
INSERT INTO community.quality_opinions(entry_id,owner_id,climb_id,climbed_on,stars,visibility,withdrawn,changed_at)
SELECT id,owner_id,climb_id,climbed_on,stars,visibility,
  deleted_at IS NOT NULL OR coalesce(roped_log->>'completion','COMPLETE')<>'COMPLETE',updated_at
FROM community.logbook_entries WHERE kind='ASCENT' AND stars IS NOT NULL
  AND coalesce(roped_log->>'completion','COMPLETE')='COMPLETE';
CREATE TABLE community.quality_summaries (
  climb_id text PRIMARY KEY, vote_count integer NOT NULL CHECK(vote_count>=0),
  distribution jsonb NOT NULL, mean double precision,
  revision bigint NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE community.displayed_grades ADD COLUMN summary_revision bigint NOT NULL DEFAULT 1;

-- Allocation is transactional, serialized by an advisory lock shared by writers.
-- Unlike a sequence, a cursor here cannot pass an allocated but uncommitted event.
CREATE TABLE community.event_clock (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  through bigint NOT NULL DEFAULT 0, floor bigint NOT NULL DEFAULT 0 CHECK(floor<=through)
);
INSERT INTO community.event_clock(singleton) VALUES(true);
CREATE TABLE community.outbox (
  sequence bigint PRIMARY KEY, id uuid NOT NULL UNIQUE,
  type text NOT NULL CHECK(type IN('logbook.entry.created','logbook.entry.updated','logbook.entry.deleted',
    'climb.grade.changed','climb.quality.changed','climb.source.changed')),
  subject_id text NOT NULL, climb_id text NOT NULL, revision bigint NOT NULL CHECK(revision>0),
  owner_id uuid, climbed_on date, occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK((type LIKE 'logbook.%')=(owner_id IS NOT NULL))
);
CREATE TABLE community.event_consumers (
  owner_id uuid NOT NULL, name text NOT NULL CHECK(name ~ '^[a-z][a-z0-9._-]{0,63}$'),
  acknowledged bigint NOT NULL, offered bigint NOT NULL CHECK(offered>=acknowledged),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(owner_id,name)
);
ALTER TABLE community.climbing_cache ADD COLUMN quality jsonb;
ALTER TABLE community.climbing_cache ADD COLUMN quality_sources jsonb NOT NULL DEFAULT '[]';
ALTER TABLE community.climbing_cache ADD COLUMN replica_version smallint NOT NULL DEFAULT 1;
-- Rebuild this disposable replica through V2 to include existing authored quality.
UPDATE community.climbing_cache_state SET through=0,ready=false;
INSERT INTO community.climbing_recompute_queue(id)
SELECT DISTINCT climb_id FROM community.quality_opinions ON CONFLICT DO NOTHING;
GRANT SELECT ON community.quality_summaries,community.outbox,community.event_clock TO rockdb_api_read;
GRANT SELECT,INSERT,UPDATE,DELETE ON community.quality_opinions,community.quality_summaries,
  community.outbox,community.event_consumers TO rockdb_api_write;
GRANT SELECT,UPDATE ON community.event_clock TO rockdb_api_write;
