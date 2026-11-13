-- rockdb:concurrent-index
CREATE INDEX CONCURRENTLY quality_opinions_climb ON community.quality_opinions(climb_id,owner_id,climbed_on DESC,changed_at DESC,entry_id);
