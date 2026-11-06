-- Read-only owner projection for grade computation and permanent aliases.
-- Human reads still require a fresh decision at the climbing owner.
CREATE TABLE community.climbing_cache_state (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 through bigint NOT NULL DEFAULT 0 CHECK(through>=0), ready boolean NOT NULL DEFAULT false,
 refreshed_at timestamptz
);
INSERT INTO community.climbing_cache_state(singleton) VALUES(true);
CREATE TABLE community.climbing_cache (
 id text PRIMARY KEY,revision bigint NOT NULL CHECK(revision>0),available boolean NOT NULL,
 aliases text[] NOT NULL,kind text NOT NULL,grade jsonb,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX community_climbing_aliases ON community.climbing_cache USING gin(aliases);
CREATE TABLE community.climbing_recompute_queue(id text PRIMARY KEY);
REVOKE ALL ON community.climbing_cache_state,community.climbing_cache,community.climbing_recompute_queue FROM PUBLIC;
GRANT SELECT ON community.climbing_cache_state,community.climbing_cache TO rockdb_api_read,rockdb_reconciliation;
GRANT SELECT,INSERT,UPDATE ON community.climbing_cache_state,community.climbing_cache,community.climbing_recompute_queue TO rockdb_api_write;
GRANT DELETE ON community.climbing_recompute_queue TO rockdb_api_write;

-- Capture authorized contents while the original human request is present.
-- The worker can later copy media and render, without retaining credentials.
ALTER TABLE catalog.collection_editions ADD COLUMN climbing_snapshot boolean NOT NULL DEFAULT false;
