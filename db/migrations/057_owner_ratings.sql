-- Logbooks remain private RockDB data. Only consented voting payloads leave in
-- the durable outbox. A global revision orders one person's votes after merges.
CREATE SEQUENCE community.owner_vote_revision MAXVALUE 9007199254740991;
CREATE TABLE community.owner_votes (
  climb_id text NOT NULL,voter_id uuid NOT NULL,content jsonb NOT NULL,
  revision bigint NOT NULL DEFAULT nextval('community.owner_vote_revision'),
  PRIMARY KEY(climb_id,voter_id)
);
CREATE TABLE community.owner_vote_outbox (
  event_id uuid PRIMARY KEY,revision bigint NOT NULL UNIQUE,payload jsonb NOT NULL,
  delivered_at timestamptz,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX owner_vote_outbox_pending ON community.owner_vote_outbox(revision) WHERE delivered_at IS NULL;
GRANT SELECT,INSERT,UPDATE ON community.owner_votes TO rockdb_api_write;
GRANT SELECT,INSERT ON community.owner_vote_outbox TO rockdb_api_write;
GRANT UPDATE(delivered_at) ON community.owner_vote_outbox TO rockdb_api_write;
GRANT USAGE,SELECT ON SEQUENCE community.owner_vote_revision TO rockdb_api_write;
-- Rebuild from actual logbook eligibility. Old manual controls and projections
-- stay intact as history and are no longer active rating inputs.
INSERT INTO community.climbing_recompute_queue(id)
SELECT DISTINCT climb_id FROM community.logbook_entries
ON CONFLICT(id) DO NOTHING;

-- Restore only the permanent consensus lock from actual retained consensus
-- decisions. No grade, quality, voter or synthetic ascent is imported here.
INSERT INTO community.owner_vote_outbox(event_id,revision,payload)
SELECT event_id,nextval('community.owner_vote_revision'),jsonb_build_object(
  'contract','rocksuite.consensus-history.v1','eventId',event_id,'climbId',climb_id,
  'gradeEverEstablished',true,'qualityEverEstablished',false,
  'evidenceReferences',jsonb_build_array('rockdb:displayed-grade-revision:'||evidence_id))
FROM (SELECT gen_random_uuid() event_id,climb_id,min(id) evidence_id
  FROM community.displayed_grade_revisions WHERE source='CONSENSUS' AND vote_count>=5 GROUP BY climb_id) history;
