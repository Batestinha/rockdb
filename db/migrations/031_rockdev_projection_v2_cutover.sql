-- Rockdev publication becomes an explicit producer approval at any active stage
-- (catalog projection contract version 2). A per-source cutover fence ends
-- version 1 delivery; the first version 2 snapshot continues from the confirmed
-- head and records the undelivered version 1 revisions it supersedes. Existing
-- snapshots and the existing head are version 1 evidence.
ALTER TABLE catalog.rockdev_projection_snapshots
  ADD COLUMN contract_version smallint NOT NULL DEFAULT 1 CHECK(contract_version IN(1,2)),
  ADD COLUMN transition_cutover_id uuid,
  ADD COLUMN skipped_revisions bigint[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT rockdev_projection_transition_contract
    CHECK((transition_cutover_id IS NULL OR contract_version=2)
      AND (transition_cutover_id IS NOT NULL OR cardinality(skipped_revisions)=0));
ALTER TABLE catalog.rockdev_projection_snapshots ALTER COLUMN contract_version DROP DEFAULT;
CREATE UNIQUE INDEX rockdev_projection_one_transition ON catalog.rockdev_projection_snapshots(source_id)
  WHERE transition_cutover_id IS NOT NULL;
ALTER TABLE catalog.rockdev_projection_head
  ADD COLUMN contract_version smallint NOT NULL DEFAULT 1 CHECK(contract_version IN(1,2));
ALTER TABLE catalog.rockdev_projection_head ALTER COLUMN contract_version DROP DEFAULT;
-- One immutable row per source is both the fence and its event evidence; the
-- stored receipt is returned verbatim to replays of the same cutover.
CREATE TABLE catalog.rockdev_projection_cutovers (
  source_id uuid PRIMARY KEY,cutover_id uuid NOT NULL UNIQUE,
  accepted_contract_version smallint NOT NULL CHECK(accepted_contract_version=2),
  fenced_at timestamptz NOT NULL,head_snapshot_id uuid REFERENCES catalog.rockdev_projection_snapshots(snapshot_id),
  head_revision bigint CHECK(head_revision>0),head_sha256 text CHECK(head_sha256 ~ '^[a-f0-9]{64}$'),
  receipt jsonb NOT NULL CHECK(jsonb_typeof(receipt)='object'),
  CHECK((head_snapshot_id IS NULL)=(head_revision IS NULL) AND (head_revision IS NULL)=(head_sha256 IS NULL))
);
ALTER TABLE catalog.rockdev_projection_snapshots ADD CONSTRAINT rockdev_projection_transition_fence
  FOREIGN KEY(transition_cutover_id) REFERENCES catalog.rockdev_projection_cutovers(cutover_id);
CREATE TRIGGER rockdev_projection_cutover_immutable BEFORE UPDATE OR DELETE ON catalog.rockdev_projection_cutovers
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER rockdev_projection_cutover_no_truncate BEFORE TRUNCATE ON catalog.rockdev_projection_cutovers
  FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
GRANT SELECT ON catalog.rockdev_projection_cutovers TO rockdb_api_read,rockdb_api_write;
GRANT INSERT ON catalog.rockdev_projection_cutovers TO rockdb_api_write;
