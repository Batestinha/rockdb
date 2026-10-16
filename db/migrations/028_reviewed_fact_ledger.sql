-- Approved source facts and reviewed field facts are immediately readable.
-- They are source-scoped claims, not an implicit merge of canonical entities.
CREATE TABLE catalog.reviewed_fact_deliveries (
  id uuid PRIMARY KEY,
  source_system text NOT NULL CHECK(source_system IN ('CLIMBING_INGEST','ROCKDEV')),
  source_id uuid NOT NULL,
  authorization_id uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[a-f0-9]{64}$'),
  payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),
  receipt jsonb NOT NULL CHECK(jsonb_typeof(receipt)='object'),
  received_at timestamptz NOT NULL,
  UNIQUE(source_system,source_id,idempotency_key)
);

CREATE TABLE catalog.reviewed_fact_revisions (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_system text NOT NULL CHECK(source_system IN ('CLIMBING_INGEST','ROCKDEV')),
  source_id uuid NOT NULL,
  observation_id text NOT NULL CHECK(length(observation_id) BETWEEN 1 AND 240),
  revision_id uuid NOT NULL,
  revision integer NOT NULL CHECK(revision>0),
  previous_revision_id uuid,
  source_subject_id text NOT NULL CHECK(length(source_subject_id) BETWEEN 1 AND 240),
  subject_kind text NOT NULL CHECK(length(subject_kind) BETWEEN 1 AND 240),
  field text NOT NULL CHECK(length(field) BETWEEN 1 AND 240),
  operation text NOT NULL CHECK(operation IN ('upsert','retract')),
  visibility catalog.visibility NOT NULL,
  previous_visibility catalog.visibility,
  scanner_derived boolean NOT NULL,
  fact_sha256 text NOT NULL CHECK(fact_sha256 ~ '^[a-f0-9]{64}$'),
  fact jsonb NOT NULL CHECK(jsonb_typeof(fact)='object'),
  geometry geometry(Geometry,4326),
  received_at timestamptz NOT NULL,
  UNIQUE(source_system,source_id,revision_id),
  UNIQUE(source_system,source_id,observation_id,revision),
  UNIQUE(source_system,source_id,observation_id,revision_id),
  CHECK((revision=1)=(previous_revision_id IS NULL)),
  CHECK(geometry IS NULL OR (ST_IsValid(geometry) AND NOT ST_IsEmpty(geometry))),
  CHECK(operation<>'retract' OR geometry IS NULL),
  FOREIGN KEY(source_system,source_id,observation_id,previous_revision_id)
    REFERENCES catalog.reviewed_fact_revisions(source_system,source_id,observation_id,revision_id)
);
CREATE INDEX reviewed_fact_geometry ON catalog.reviewed_fact_revisions USING gist(geometry) WHERE geometry IS NOT NULL;
CREATE INDEX reviewed_fact_subject ON catalog.reviewed_fact_revisions(source_system,source_id,source_subject_id,sequence);
CREATE TABLE catalog.reviewed_fact_heads (
  source_system text NOT NULL,
  source_id uuid NOT NULL,
  observation_id text NOT NULL,
  revision_id uuid NOT NULL,
  PRIMARY KEY(source_system,source_id,observation_id),
  FOREIGN KEY(source_system,source_id,observation_id,revision_id)
    REFERENCES catalog.reviewed_fact_revisions(source_system,source_id,observation_id,revision_id)
);
CREATE VIEW catalog.current_reviewed_facts AS
  SELECT revision.* FROM catalog.reviewed_fact_heads head
  JOIN catalog.reviewed_fact_revisions revision USING(source_system,source_id,observation_id,revision_id);

CREATE TRIGGER reviewed_fact_deliveries_immutable BEFORE UPDATE OR DELETE ON catalog.reviewed_fact_deliveries
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER reviewed_fact_revisions_immutable BEFORE UPDATE OR DELETE ON catalog.reviewed_fact_revisions
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER reviewed_fact_deliveries_no_truncate BEFORE TRUNCATE ON catalog.reviewed_fact_deliveries
  FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER reviewed_fact_revisions_no_truncate BEFORE TRUNCATE ON catalog.reviewed_fact_revisions
  FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();

GRANT SELECT ON catalog.reviewed_fact_deliveries,catalog.reviewed_fact_revisions,
  catalog.reviewed_fact_heads,catalog.current_reviewed_facts TO rockdb_api_read,rockdb_api_write;
GRANT INSERT ON catalog.reviewed_fact_deliveries,catalog.reviewed_fact_revisions TO rockdb_api_write;
GRANT INSERT,UPDATE ON catalog.reviewed_fact_heads TO rockdb_api_write;
GRANT USAGE,SELECT ON SEQUENCE catalog.reviewed_fact_revisions_sequence_seq TO rockdb_api_write;
