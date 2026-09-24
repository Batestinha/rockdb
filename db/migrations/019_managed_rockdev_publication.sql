-- Curator admission remains a proposal decision. Once admitted, this ledger
-- authorizes optimistic source-managed revisions without weakening Catalog
-- ownership or overwriting independent curator edits.
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM catalog.problems problem JOIN catalog.entities entity ON entity.id=problem.entity_id
    WHERE entity.state='PUBLISHED' AND (problem.description IS NULL OR btrim(problem.description)='')) THEN
    RAISE EXCEPTION 'managed publication migration requires descriptions for every active problem';
  END IF;
  IF EXISTS(SELECT 1 FROM catalog.publication_proposals proposal
    CROSS JOIN LATERAL jsonb_array_elements(proposal.payload->'changes') change(value)
    WHERE proposal.schema_version=3 AND proposal.state IN('SUBMITTED','IN_REVIEW','CHANGES_REQUESTED')
      AND change.value->>'entityKind'='PROBLEM'
      AND (nullif(btrim(change.value->>'description'),'') IS NULL OR change.value->>'stableCode' !~ '^R[0-9]{3,}$')) THEN
    RAISE EXCEPTION 'managed publication migration requires descriptions and stable codes in pending Rockdev problems';
  END IF;
END $$;

ALTER TABLE catalog.problems
  ALTER COLUMN canonical_name DROP NOT NULL,
  ADD COLUMN stable_code text CHECK(stable_code IS NULL OR stable_code~'^R[0-9]{3,}$'),
  ADD COLUMN presentation_name text GENERATED ALWAYS AS
    (coalesce(canonical_name,CASE WHEN stable_code IS NOT NULL THEN 'Problem '||stable_code END)) STORED,
  ADD CONSTRAINT catalog_problem_presentation_name CHECK(canonical_name IS NOT NULL OR stable_code IS NOT NULL),
  ADD CONSTRAINT catalog_problem_description_nonblank CHECK(description IS NULL OR length(btrim(description)) BETWEEN 1 AND 10000);
DROP INDEX catalog.catalog_problems_name_trgm_idx;
DROP INDEX catalog.catalog_problems_search_idx;
ALTER TABLE catalog.problems DROP COLUMN search_document;
ALTER TABLE catalog.problems ADD COLUMN search_document tsvector GENERATED ALWAYS AS(
  setweight(to_tsvector('simple',coalesce(canonical_name,CASE WHEN stable_code IS NOT NULL THEN 'Problem '||stable_code END,'')),'A')||
  setweight(to_tsvector('simple',coalesce(stable_code,'')),'A')||
  setweight(to_tsvector('simple',coalesce(description,'')),'B')) STORED;
CREATE INDEX catalog_problems_name_trgm_idx ON catalog.problems USING gin(presentation_name gin_trgm_ops);
CREATE INDEX catalog_problems_search_idx ON catalog.problems USING gin(search_document);
CREATE INDEX catalog_problem_stable_code_idx ON catalog.problems(stable_code) WHERE stable_code IS NOT NULL;

ALTER TABLE catalog.topos
  ADD COLUMN managed_drawing_revision_id uuid,
  ADD COLUMN managed_revision_number bigint CHECK(managed_revision_number>0),
  ADD COLUMN managed_rendered_png_sha256 text CHECK(managed_rendered_png_sha256~'^[a-f0-9]{64}$'),
  ADD COLUMN managed_render_verified_at timestamptz,
  ADD CONSTRAINT catalog_topo_managed_render_complete CHECK(
    (managed_drawing_revision_id IS NULL AND managed_revision_number IS NULL AND managed_rendered_png_sha256 IS NULL AND managed_render_verified_at IS NULL)
    OR (managed_drawing_revision_id IS NOT NULL AND managed_revision_number IS NOT NULL
      AND managed_rendered_png_sha256 IS NOT NULL AND managed_render_verified_at IS NOT NULL));

CREATE TABLE catalog.managed_source_links(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  accepted_proposal_id uuid NOT NULL UNIQUE REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  drawing_document_id uuid NOT NULL UNIQUE,
  boulder_entity_id uuid NOT NULL REFERENCES catalog.places(entity_id) ON DELETE RESTRICT,
  topo_entity_id uuid NOT NULL UNIQUE REFERENCES catalog.topos(entity_id) ON DELETE RESTRICT,
  visibility catalog.visibility NOT NULL,
  admission_idempotency_key text NOT NULL CHECK(length(admission_idempotency_key) BETWEEN 1 AND 255),
  admission_request_sha256 text NOT NULL CHECK(admission_request_sha256~'^[a-f0-9]{64}$'),
  state text NOT NULL DEFAULT 'ACTIVE' CHECK(state IN('ACTIVE','PAUSED_CONFLICT','DISCONNECTED')),
  accepted_by uuid NOT NULL,
  accepted_authorization_decision_id uuid NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  conflict_detail jsonb,
  disconnected_by uuid,
  disconnected_authorization_decision_id uuid,
  disconnect_mutation_id uuid UNIQUE,
  disconnected_at timestamptz,
  disconnect_reason text,
  FOREIGN KEY(accepted_authorization_decision_id,accepted_by)
    REFERENCES catalog.actor_snapshots(provider_decision_id,topomare_user_id) ON DELETE RESTRICT,
  FOREIGN KEY(disconnected_authorization_decision_id,disconnected_by)
    REFERENCES catalog.actor_snapshots(provider_decision_id,topomare_user_id) ON DELETE RESTRICT,
  CHECK((state='PAUSED_CONFLICT')=(conflict_detail IS NOT NULL)),
  CHECK((state='DISCONNECTED')=(disconnected_at IS NOT NULL)),
  CHECK((disconnected_at IS NULL)=(disconnected_by IS NULL)),
  CHECK((disconnected_at IS NULL)=(disconnect_mutation_id IS NULL)),
  CHECK(disconnect_reason IS NULL OR length(btrim(disconnect_reason)) BETWEEN 1 AND 10000)
);

CREATE TABLE catalog.managed_problem_mappings(
  link_id uuid NOT NULL REFERENCES catalog.managed_source_links(id) ON DELETE RESTRICT,
  rockdev_problem_id uuid NOT NULL,
  stable_code text NOT NULL CHECK(stable_code~'^R[0-9]{3,}$'),
  layer_id text NOT NULL CHECK(length(layer_id) BETWEEN 1 AND 255),
  sort_order integer NOT NULL CHECK(sort_order BETWEEN 0 AND 999),
  problem_entity_id uuid NOT NULL REFERENCES catalog.problems(entity_id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(link_id,rockdev_problem_id),
  UNIQUE(link_id,stable_code),UNIQUE(link_id,layer_id),UNIQUE(link_id,sort_order),UNIQUE(link_id,problem_entity_id)
);

CREATE TABLE catalog.managed_revision_requests(
  link_id uuid NOT NULL REFERENCES catalog.managed_source_links(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL CHECK(length(idempotency_key) BETWEEN 1 AND 255),
  source_revision text NOT NULL CHECK(length(source_revision) BETWEEN 1 AND 255),
  request_sha256 text NOT NULL CHECK(request_sha256~'^[a-f0-9]{64}$'),
  request_payload jsonb NOT NULL CHECK(jsonb_typeof(request_payload)='object'),
  response_payload jsonb NOT NULL CHECK(jsonb_typeof(response_payload)='object'),
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(link_id,idempotency_key),UNIQUE(link_id,source_revision)
);
CREATE TRIGGER catalog_managed_revision_requests_immutable BEFORE UPDATE OR DELETE ON catalog.managed_revision_requests
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();

CREATE TABLE catalog.managed_entity_versions(
  link_id uuid NOT NULL REFERENCES catalog.managed_source_links(id) ON DELETE RESTRICT,
  entity_id uuid NOT NULL REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK(version>0),
  source_revision text NOT NULL CHECK(length(source_revision) BETWEEN 1 AND 255),
  operation text NOT NULL CHECK(operation IN('CREATE','UPDATE','RETIRE','REACTIVATE')),
  snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object'),
  snapshot_sha256 text NOT NULL CHECK(snapshot_sha256~'^[a-f0-9]{64}$'
    AND snapshot_sha256=catalog.canonical_json_sha256(snapshot)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(entity_id,version),UNIQUE(link_id,source_revision,entity_id)
);
CREATE TRIGGER catalog_managed_entity_versions_immutable BEFORE UPDATE OR DELETE ON catalog.managed_entity_versions
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();

-- Managed source revisions are first-class Catalog versions. Human proposal
-- versions keep their proposal/curator attribution; managed versions instead
-- bind the admitted source link and exact immutable source revision.
ALTER TABLE catalog.entity_versions
  ALTER COLUMN proposal_id DROP NOT NULL,
  ALTER COLUMN published_by DROP NOT NULL,
  ADD COLUMN managed_link_id uuid REFERENCES catalog.managed_source_links(id) ON DELETE RESTRICT,
  ADD COLUMN managed_source_revision text CHECK(managed_source_revision IS NULL OR length(managed_source_revision) BETWEEN 1 AND 255),
  ADD CONSTRAINT catalog_entity_version_origin CHECK(
    (proposal_id IS NOT NULL AND published_by IS NOT NULL AND managed_link_id IS NULL AND managed_source_revision IS NULL)
    OR (proposal_id IS NULL AND published_by IS NULL AND managed_link_id IS NOT NULL AND managed_source_revision IS NOT NULL)
  ),
  ADD CONSTRAINT catalog_managed_entity_version_unique UNIQUE(managed_link_id,managed_source_revision,entity_id);

DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdb_api_write') THEN
    GRANT SELECT,INSERT,UPDATE ON catalog.managed_source_links TO rockdb_api_write;
    GRANT SELECT,INSERT ON catalog.managed_problem_mappings,catalog.managed_revision_requests,catalog.managed_entity_versions TO rockdb_api_write;
    GRANT INSERT ON catalog.entity_versions TO rockdb_api_write;
    GRANT UPDATE(canonical_name,stable_code,grade_system,grade_value,description) ON catalog.problems TO rockdb_api_write;
    GRANT UPDATE(managed_drawing_revision_id,managed_revision_number,managed_rendered_png_sha256,managed_render_verified_at) ON catalog.topos TO rockdb_api_write;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdb_api_read') THEN
    GRANT SELECT ON catalog.managed_source_links,catalog.managed_problem_mappings,catalog.managed_revision_requests,
      catalog.managed_entity_versions TO rockdb_api_read;
  END IF;
END $$;
