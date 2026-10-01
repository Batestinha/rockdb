-- Immutable source-fact proposals. Transport cannot mutate canonical Catalog.
CREATE TABLE catalog.approved_source_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_system text NOT NULL CHECK(source_system='CLIMBING_INGEST'),
  source_document_id uuid NOT NULL,
  approving_user_id uuid NOT NULL,
  authorization_id uuid NOT NULL,
  idempotency_key uuid NOT NULL UNIQUE,
  payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[a-f0-9]{64}$'),
  payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE catalog.approved_source_fact_dispositions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id uuid NOT NULL REFERENCES catalog.approved_source_deliveries(id),
  fact_sha256 text NOT NULL CHECK(fact_sha256 ~ '^[a-f0-9]{64}$'),
  disposition text NOT NULL CHECK(disposition IN('LINKED','DECLINED')),
  proposal_id uuid REFERENCES catalog.publication_proposals(id),
  curator_user_id uuid NOT NULL,
  provider_decision_id uuid NOT NULL,
  request_id uuid NOT NULL,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(request_id,fact_sha256),
  CHECK((disposition='LINKED')=(proposal_id IS NOT NULL)),
  FOREIGN KEY(provider_decision_id,curator_user_id)
    REFERENCES catalog.actor_snapshots(provider_decision_id,topomare_user_id)
);
CREATE TRIGGER approved_source_delivery_immutable BEFORE UPDATE OR DELETE ON catalog.approved_source_deliveries
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER approved_source_fact_disposition_immutable BEFORE UPDATE OR DELETE ON catalog.approved_source_fact_dispositions
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdb_api_read') THEN
    REVOKE ALL ON catalog.approved_source_deliveries,catalog.approved_source_fact_dispositions FROM rockdb_api_read;
    GRANT SELECT ON catalog.approved_source_deliveries,catalog.approved_source_fact_dispositions TO rockdb_api_read;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdb_api_write') THEN
    REVOKE ALL ON catalog.approved_source_deliveries,catalog.approved_source_fact_dispositions FROM rockdb_api_write;
    GRANT SELECT,INSERT ON catalog.approved_source_deliveries,catalog.approved_source_fact_dispositions TO rockdb_api_write;
  END IF;
END $$;
