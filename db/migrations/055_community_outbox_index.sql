-- rockdb:concurrent-index
CREATE INDEX CONCURRENTLY community_outbox_owner ON community.outbox(owner_id,sequence) WHERE owner_id IS NOT NULL;
