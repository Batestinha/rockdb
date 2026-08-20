CREATE TYPE catalog.entity_kind AS ENUM ('PLACE', 'PROBLEM', 'TOPO');
CREATE TYPE catalog.place_kind AS ENUM ('REGION', 'AREA', 'CRAG', 'SECTOR', 'BOULDER');
CREATE TYPE catalog.visibility AS ENUM ('PRIVATE', 'MEMBERS', 'PUBLIC');
CREATE TYPE catalog.entity_state AS ENUM ('PUBLISHED', 'RETIRED');
CREATE TYPE catalog.proposal_source AS ENUM ('CLIMBING_INGEST', 'ROCKDEV');
CREATE TYPE catalog.proposal_state AS ENUM (
  'SUBMITTED', 'IN_REVIEW', 'CHANGES_REQUESTED',
  'ACCEPTED', 'REJECTED', 'WITHDRAWN'
);
CREATE TYPE catalog.proposal_decision AS ENUM (
  'CREATE', 'UPDATE', 'MERGE', 'REQUEST_CHANGES', 'REJECT'
);

CREATE TABLE catalog.publication_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_system catalog.proposal_source NOT NULL,
  source_record_id text NOT NULL CHECK (length(source_record_id) BETWEEN 1 AND 255),
  source_version text NOT NULL CHECK (length(source_version) BETWEEN 1 AND 255),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 255),
  schema_version integer NOT NULL CHECK (schema_version > 0),
  submitted_by uuid NOT NULL,
  submitted_authorization_decision_id uuid NOT NULL,
  state catalog.proposal_state NOT NULL DEFAULT 'SUBMITTED',
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  payload_sha256 text NOT NULL CHECK (
    payload_sha256 ~ '^[a-f0-9]{64}$'
    AND payload_sha256 = catalog.canonical_json_sha256(payload)
  ),
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (source_system, idempotency_key),
  UNIQUE (source_system, source_record_id, source_version),
  UNIQUE (id, source_system, source_record_id, source_version),
  FOREIGN KEY (submitted_authorization_decision_id, submitted_by)
    REFERENCES catalog.actor_snapshots (provider_decision_id, topomare_user_id)
    ON DELETE RESTRICT
);
CREATE TRIGGER catalog_proposals_touch_updated_at
BEFORE UPDATE ON catalog.publication_proposals
FOR EACH ROW EXECUTE FUNCTION rockdb.touch_updated_at();

CREATE FUNCTION catalog.enforce_proposal_initial_state()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.state <> 'SUBMITTED' THEN
    RAISE EXCEPTION 'new catalog proposals must start in SUBMITTED state'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_proposal_initial_state';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER catalog_proposal_initial_state
BEFORE INSERT ON catalog.publication_proposals
FOR EACH ROW EXECUTE FUNCTION catalog.enforce_proposal_initial_state();
CREATE INDEX catalog_proposals_review_queue_idx
ON catalog.publication_proposals (state, submitted_at)
WHERE state IN ('SUBMITTED', 'IN_REVIEW', 'CHANGES_REQUESTED');

CREATE TABLE catalog.proposal_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id uuid NOT NULL REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  decision catalog.proposal_decision NOT NULL,
  decided_by uuid NOT NULL,
  authorization_decision_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 10_000),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, proposal_id),
  FOREIGN KEY (authorization_decision_id, decided_by)
    REFERENCES catalog.actor_snapshots (provider_decision_id, topomare_user_id)
    ON DELETE RESTRICT
);

CREATE TABLE catalog.entities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind catalog.entity_kind NOT NULL,
  visibility catalog.visibility NOT NULL,
  state catalog.entity_state NOT NULL DEFAULT 'PUBLISHED',
  current_version integer NOT NULL CHECK (current_version > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER catalog_entities_touch_updated_at
BEFORE UPDATE ON catalog.entities
FOR EACH ROW EXECUTE FUNCTION rockdb.touch_updated_at();

CREATE TABLE catalog.places (
  entity_id uuid PRIMARY KEY REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  place_kind catalog.place_kind NOT NULL,
  parent_entity_id uuid REFERENCES catalog.places(entity_id) ON DELETE RESTRICT,
  canonical_name text NOT NULL CHECK (length(btrim(canonical_name)) BETWEEN 1 AND 240),
  aliases text[] NOT NULL DEFAULT ARRAY[]::text[],
  location geometry(Geometry, 4326),
  CHECK (parent_entity_id IS NULL OR parent_entity_id <> entity_id)
);
CREATE INDEX catalog_places_parent_idx ON catalog.places (parent_entity_id);
CREATE INDEX catalog_places_location_idx ON catalog.places USING gist (location);
CREATE INDEX catalog_places_name_trgm_idx
ON catalog.places USING gin (canonical_name gin_trgm_ops);

CREATE TABLE catalog.problems (
  entity_id uuid PRIMARY KEY REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  boulder_entity_id uuid NOT NULL REFERENCES catalog.places(entity_id) ON DELETE RESTRICT,
  canonical_name text NOT NULL CHECK (length(btrim(canonical_name)) BETWEEN 1 AND 240),
  grade_system text CHECK (grade_system IS NULL OR length(grade_system) BETWEEN 1 AND 50),
  grade_value text CHECK (grade_value IS NULL OR length(grade_value) BETWEEN 1 AND 50),
  description text CHECK (description IS NULL OR length(description) <= 10_000),
  search_document tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', coalesce(canonical_name, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(description, '')), 'B')
  ) STORED
);
CREATE INDEX catalog_problems_boulder_idx ON catalog.problems (boulder_entity_id);
CREATE INDEX catalog_problems_name_trgm_idx
ON catalog.problems USING gin (canonical_name gin_trgm_ops);
CREATE INDEX catalog_problems_search_idx ON catalog.problems USING gin (search_document);

CREATE TABLE catalog.media_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  object_key text NOT NULL UNIQUE CHECK (
    object_key = 'catalog/sha256/' || left(sha256, 2) || '/' || sha256
  ),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  byte_size bigint NOT NULL CHECK (byte_size BETWEEN 1 AND 9007199254740991),
  width integer NOT NULL CHECK (width > 0),
  height integer NOT NULL CHECK (height > 0),
  canonical_pixel_sha256 text NOT NULL CHECK (canonical_pixel_sha256 ~ '^[a-f0-9]{64}$'),
  pixel_decoder_sha256 text NOT NULL CHECK (pixel_decoder_sha256 ~ '^[a-f0-9]{64}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (sha256)
);

CREATE FUNCTION catalog.lock_media_asset_against_reconciliation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(
    hashtextextended('catalog.media-assets-reconciliation.v1', 0)
  );
  RETURN NEW;
END;
$$;
CREATE TRIGGER catalog_media_asset_reconciliation_lock
BEFORE INSERT ON catalog.media_assets
FOR EACH STATEMENT EXECUTE FUNCTION catalog.lock_media_asset_against_reconciliation();

CREATE TABLE catalog.topos (
  entity_id uuid PRIMARY KEY REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  photo_asset_id uuid NOT NULL REFERENCES catalog.media_assets(id) ON DELETE RESTRICT,
  export_asset_id uuid NOT NULL REFERENCES catalog.media_assets(id) ON DELETE RESTRICT,
  background_sha256 text NOT NULL CHECK (background_sha256 ~ '^[a-f0-9]{64}$'),
  drawing_document_id uuid NOT NULL,
  media_checkpoint_id uuid NOT NULL,
  UNIQUE (drawing_document_id, export_asset_id)
);

CREATE TABLE catalog.topo_lines (
  topo_entity_id uuid NOT NULL REFERENCES catalog.topos(entity_id) ON DELETE RESTRICT,
  problem_entity_id uuid NOT NULL REFERENCES catalog.problems(entity_id) ON DELETE RESTRICT,
  layer_id text NOT NULL CHECK (length(layer_id) BETWEEN 1 AND 255),
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  sort_order integer NOT NULL CHECK (sort_order BETWEEN 0 AND 999),
  PRIMARY KEY (topo_entity_id, layer_id),
  UNIQUE (topo_entity_id, problem_entity_id),
  UNIQUE (topo_entity_id, sort_order)
);

CREATE TABLE catalog.entity_versions (
  entity_id uuid NOT NULL REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  proposal_id uuid NOT NULL REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  snapshot_sha256 text NOT NULL CHECK (
    snapshot_sha256 ~ '^[a-f0-9]{64}$'
    AND snapshot_sha256 = catalog.canonical_json_sha256(snapshot)
  ),
  published_by uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (entity_id, version),
  UNIQUE (entity_id, proposal_id)
);

CREATE TABLE catalog.source_references (
  entity_id uuid NOT NULL REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  source_system catalog.proposal_source NOT NULL,
  source_record_id text NOT NULL CHECK (length(source_record_id) BETWEEN 1 AND 255),
  source_entity_ref text NOT NULL CHECK (length(source_entity_ref) BETWEEN 1 AND 255),
  source_version text NOT NULL CHECK (length(source_version) BETWEEN 1 AND 255),
  linked_by_proposal_id uuid NOT NULL REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  linked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (source_system, source_record_id, source_entity_ref),
  UNIQUE (entity_id, source_system, source_record_id, source_entity_ref),
  FOREIGN KEY (
    linked_by_proposal_id, source_system, source_record_id, source_version
  ) REFERENCES catalog.publication_proposals (
    id, source_system, source_record_id, source_version
  ) ON DELETE RESTRICT
);

CREATE TABLE catalog.source_observations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entity_id uuid NOT NULL REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  proposal_id uuid NOT NULL REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  source_system catalog.proposal_source NOT NULL,
  source_record_id text NOT NULL CHECK (length(source_record_id) BETWEEN 1 AND 255),
  source_entity_ref text NOT NULL CHECK (length(source_entity_ref) BETWEEN 1 AND 255),
  source_version text NOT NULL CHECK (length(source_version) BETWEEN 1 AND 255),
  observed_by uuid NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (proposal_id, source_entity_ref),
  FOREIGN KEY (entity_id, source_system, source_record_id, source_entity_ref)
    REFERENCES catalog.source_references (
      entity_id, source_system, source_record_id, source_entity_ref
    ) ON DELETE RESTRICT,
  FOREIGN KEY (proposal_id, source_system, source_record_id, source_version)
    REFERENCES catalog.publication_proposals (
      id, source_system, source_record_id, source_version
    ) ON DELETE RESTRICT
);
CREATE INDEX catalog_source_observations_source_idx
ON catalog.source_observations (
  source_system, source_record_id, source_entity_ref, observed_at DESC
);

CREATE TABLE catalog.proposal_entity_links (
  proposal_id uuid NOT NULL REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  source_entity_ref text NOT NULL CHECK (length(source_entity_ref) BETWEEN 1 AND 255),
  entity_id uuid NOT NULL REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  decision_id uuid NOT NULL,
  PRIMARY KEY (proposal_id, source_entity_ref),
  FOREIGN KEY (decision_id, proposal_id)
    REFERENCES catalog.proposal_decisions (id, proposal_id) ON DELETE RESTRICT,
  FOREIGN KEY (entity_id, proposal_id)
    REFERENCES catalog.entity_versions (entity_id, proposal_id) ON DELETE RESTRICT
);

CREATE TABLE catalog.publication_receipts (
  proposal_id uuid PRIMARY KEY REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  result_sha256 text NOT NULL CHECK (
    result_sha256 ~ '^[a-f0-9]{64}$'
    AND result_sha256 = catalog.canonical_json_sha256(result)
  ),
  published_by uuid NOT NULL,
  authorization_decision_id uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (authorization_decision_id, published_by)
    REFERENCES catalog.actor_snapshots (provider_decision_id, topomare_user_id)
    ON DELETE RESTRICT
);

CREATE TABLE catalog.outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  topic text NOT NULL CHECK (topic ~ '^[a-z0-9][a-z0-9._-]*$'),
  aggregate_id uuid NOT NULL,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivered_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text
);
CREATE INDEX catalog_outbox_pending_idx ON catalog.outbox (id) WHERE delivered_at IS NULL;

CREATE FUNCTION catalog.prevent_proposal_content_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    NEW.id, NEW.source_system, NEW.source_record_id, NEW.source_version,
    NEW.idempotency_key, NEW.schema_version, NEW.submitted_by,
    NEW.submitted_authorization_decision_id,
    NEW.payload, NEW.payload_sha256, NEW.submitted_at
  ) IS DISTINCT FROM ROW(
    OLD.id, OLD.source_system, OLD.source_record_id, OLD.source_version,
    OLD.idempotency_key, OLD.schema_version, OLD.submitted_by,
    OLD.submitted_authorization_decision_id,
    OLD.payload, OLD.payload_sha256, OLD.submitted_at
  ) THEN
    RAISE EXCEPTION 'catalog proposal identity and payload are immutable'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_proposal_content_immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER catalog_proposal_content_immutable
BEFORE UPDATE ON catalog.publication_proposals
FOR EACH ROW EXECUTE FUNCTION catalog.prevent_proposal_content_mutation();

CREATE FUNCTION catalog.enforce_proposal_state_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE transition_allowed boolean;
BEGIN
  IF NEW.state = OLD.state THEN RETURN NEW; END IF;
  transition_allowed := CASE OLD.state
    WHEN 'SUBMITTED' THEN NEW.state IN (
      'IN_REVIEW', 'CHANGES_REQUESTED', 'ACCEPTED', 'REJECTED', 'WITHDRAWN'
    )
    WHEN 'IN_REVIEW' THEN NEW.state IN (
      'CHANGES_REQUESTED', 'ACCEPTED', 'REJECTED', 'WITHDRAWN'
    )
    WHEN 'CHANGES_REQUESTED' THEN NEW.state IN (
      'SUBMITTED', 'IN_REVIEW', 'REJECTED', 'WITHDRAWN'
    )
    ELSE false
  END;
  IF NOT transition_allowed THEN
    RAISE EXCEPTION 'invalid catalog proposal state transition from % to %', OLD.state, NEW.state
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_proposal_state_transition';
  END IF;
  IF NEW.state = 'ACCEPTED' AND NOT EXISTS (
    SELECT 1 FROM catalog.publication_receipts WHERE proposal_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'accepted catalog proposal requires a publication receipt'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_accepted_proposal_receipt';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER catalog_proposal_state_transition
BEFORE UPDATE OF state ON catalog.publication_proposals
FOR EACH ROW EXECUTE FUNCTION catalog.enforce_proposal_state_transition();

CREATE FUNCTION catalog.prevent_entity_kind_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.kind IS DISTINCT FROM OLD.kind THEN
    RAISE EXCEPTION 'catalog entity kind is immutable'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_entity_kind_immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER catalog_entity_kind_immutable
BEFORE UPDATE OF kind ON catalog.entities
FOR EACH ROW EXECUTE FUNCTION catalog.prevent_entity_kind_mutation();

CREATE FUNCTION catalog.validate_typed_entity_kind()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE expected_kind catalog.entity_kind; actual_kind catalog.entity_kind;
BEGIN
  expected_kind := CASE TG_TABLE_NAME
    WHEN 'places' THEN 'PLACE'::catalog.entity_kind
    WHEN 'problems' THEN 'PROBLEM'::catalog.entity_kind
    WHEN 'topos' THEN 'TOPO'::catalog.entity_kind
  END;
  SELECT kind INTO actual_kind FROM catalog.entities WHERE id = NEW.entity_id;
  IF actual_kind IS DISTINCT FROM expected_kind THEN
    RAISE EXCEPTION 'catalog typed row does not match entity kind'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_typed_entity_kind';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER catalog_place_entity_kind BEFORE INSERT OR UPDATE OF entity_id ON catalog.places
FOR EACH ROW EXECUTE FUNCTION catalog.validate_typed_entity_kind();
CREATE TRIGGER catalog_problem_entity_kind BEFORE INSERT OR UPDATE OF entity_id ON catalog.problems
FOR EACH ROW EXECUTE FUNCTION catalog.validate_typed_entity_kind();
CREATE TRIGGER catalog_topo_entity_kind BEFORE INSERT OR UPDATE OF entity_id ON catalog.topos
FOR EACH ROW EXECUTE FUNCTION catalog.validate_typed_entity_kind();
CREATE TRIGGER catalog_place_entity_id_immutable
BEFORE UPDATE OF entity_id ON catalog.places
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_problem_entity_id_immutable
BEFORE UPDATE OF entity_id ON catalog.problems
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_topo_entity_id_immutable
BEFORE UPDATE OF entity_id ON catalog.topos
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();

CREATE FUNCTION catalog.validate_entity_has_typed_row()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE shape_count integer;
BEGIN
  SELECT
    (SELECT count(*) FROM catalog.places WHERE entity_id = NEW.id) +
    (SELECT count(*) FROM catalog.problems WHERE entity_id = NEW.id) +
    (SELECT count(*) FROM catalog.topos WHERE entity_id = NEW.id)
  INTO shape_count;
  IF shape_count <> 1 OR NOT (
    (NEW.kind = 'PLACE' AND EXISTS (SELECT 1 FROM catalog.places WHERE entity_id = NEW.id)) OR
    (NEW.kind = 'PROBLEM' AND EXISTS (SELECT 1 FROM catalog.problems WHERE entity_id = NEW.id)) OR
    (NEW.kind = 'TOPO' AND EXISTS (SELECT 1 FROM catalog.topos WHERE entity_id = NEW.id))
  ) THEN
    RAISE EXCEPTION 'catalog entity requires exactly one matching typed row'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_entity_typed_shape_required';
  END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER catalog_entity_typed_shape_required
AFTER INSERT OR UPDATE ON catalog.entities
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_entity_has_typed_row();

CREATE FUNCTION catalog.validate_entity_shape_after_typed_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE target_entity_id uuid; target_entity catalog.entities%ROWTYPE; shape_count integer;
BEGIN
  target_entity_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.entity_id ELSE NEW.entity_id END;
  SELECT * INTO target_entity FROM catalog.entities WHERE id = target_entity_id;
  IF target_entity.id IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  SELECT
    (SELECT count(*) FROM catalog.places WHERE entity_id = target_entity_id) +
    (SELECT count(*) FROM catalog.problems WHERE entity_id = target_entity_id) +
    (SELECT count(*) FROM catalog.topos WHERE entity_id = target_entity_id)
  INTO shape_count;
  IF shape_count <> 1 OR NOT (
    (target_entity.kind = 'PLACE' AND EXISTS (
      SELECT 1 FROM catalog.places WHERE entity_id = target_entity_id
    )) OR
    (target_entity.kind = 'PROBLEM' AND EXISTS (
      SELECT 1 FROM catalog.problems WHERE entity_id = target_entity_id
    )) OR
    (target_entity.kind = 'TOPO' AND EXISTS (
      SELECT 1 FROM catalog.topos WHERE entity_id = target_entity_id
    ))
  ) THEN
    RAISE EXCEPTION 'catalog entity requires exactly one matching typed row'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_entity_typed_shape_required';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER catalog_place_typed_shape_required
AFTER INSERT OR UPDATE OR DELETE ON catalog.places
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_entity_shape_after_typed_change();
CREATE CONSTRAINT TRIGGER catalog_problem_typed_shape_required
AFTER INSERT OR UPDATE OR DELETE ON catalog.problems
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_entity_shape_after_typed_change();
CREATE CONSTRAINT TRIGGER catalog_topo_typed_shape_required
AFTER INSERT OR UPDATE OR DELETE ON catalog.topos
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_entity_shape_after_typed_change();

CREATE FUNCTION catalog.validate_entity_current_version()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE target_entity_id uuid; target_version integer;
BEGIN
  IF TG_TABLE_NAME = 'entities' THEN
    target_entity_id := NEW.id;
    target_version := NEW.current_version;
  ELSE
    target_entity_id := NEW.entity_id;
    SELECT current_version INTO target_version
    FROM catalog.entities WHERE id = target_entity_id;
  END IF;
  IF target_version IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM catalog.entity_versions
    WHERE entity_id = target_entity_id AND version = target_version
  ) THEN
    RAISE EXCEPTION 'catalog current version must reference retained entity history'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_entity_current_version_required';
  END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER catalog_entity_current_version_required
AFTER INSERT OR UPDATE OF current_version ON catalog.entities
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_entity_current_version();
CREATE CONSTRAINT TRIGGER catalog_entity_version_current_required
AFTER INSERT ON catalog.entity_versions
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_entity_current_version();

CREATE FUNCTION catalog.validate_problem_boulder()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE target_kind catalog.place_kind;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('catalog.place-hierarchy.v1', 0));
  IF TG_TABLE_NAME = 'problems' THEN
    SELECT place_kind INTO target_kind FROM catalog.places WHERE entity_id = NEW.boulder_entity_id;
    IF target_kind IS DISTINCT FROM 'BOULDER' THEN
      RAISE EXCEPTION 'catalog problem requires a boulder'
        USING ERRCODE = '23514', CONSTRAINT = 'catalog_problem_requires_boulder';
    END IF;
  ELSIF OLD.place_kind = 'BOULDER' AND NEW.place_kind <> 'BOULDER'
        AND EXISTS (SELECT 1 FROM catalog.problems WHERE boulder_entity_id = OLD.entity_id) THEN
    RAISE EXCEPTION 'referenced boulder kind cannot change'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_boulder_kind_referenced';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER catalog_problem_requires_boulder
BEFORE INSERT OR UPDATE OF boulder_entity_id ON catalog.problems
FOR EACH ROW EXECUTE FUNCTION catalog.validate_problem_boulder();
CREATE TRIGGER catalog_boulder_kind_referenced
BEFORE UPDATE OF place_kind ON catalog.places
FOR EACH ROW EXECUTE FUNCTION catalog.validate_problem_boulder();

CREATE FUNCTION catalog.validate_place_hierarchy()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE cycle_found boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('catalog.place-hierarchy.v1', 0));
  WITH RECURSIVE ancestors(id, parent_id, path, cycle) AS (
    SELECT entity_id, parent_entity_id, ARRAY[entity_id], false
    FROM catalog.places WHERE entity_id = NEW.entity_id
    UNION ALL
    SELECT parent.entity_id, parent.parent_entity_id,
           ancestors.path || parent.entity_id,
           parent.entity_id = ANY(ancestors.path)
    FROM catalog.places AS parent
    JOIN ancestors ON parent.entity_id = ancestors.parent_id
    WHERE NOT ancestors.cycle
  )
  SELECT coalesce(bool_or(cycle), false) INTO cycle_found FROM ancestors;
  IF cycle_found THEN
    RAISE EXCEPTION 'catalog place hierarchy cannot contain a cycle'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_place_hierarchy_acyclic';
  END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER catalog_place_hierarchy_acyclic
AFTER INSERT OR UPDATE OF parent_entity_id ON catalog.places
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_place_hierarchy();

CREATE TRIGGER catalog_proposal_decision_immutable
BEFORE UPDATE OR DELETE ON catalog.proposal_decisions
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_entity_version_immutable
BEFORE UPDATE OR DELETE ON catalog.entity_versions
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_proposal_entity_link_immutable
BEFORE UPDATE OR DELETE ON catalog.proposal_entity_links
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_source_reference_immutable
BEFORE UPDATE OR DELETE ON catalog.source_references
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_source_observation_immutable
BEFORE UPDATE OR DELETE ON catalog.source_observations
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_publication_receipt_immutable
BEFORE UPDATE OR DELETE ON catalog.publication_receipts
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_media_asset_immutable
BEFORE UPDATE OR DELETE ON catalog.media_assets
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_publication_proposal_reject_truncate
BEFORE TRUNCATE ON catalog.publication_proposals
FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_proposal_decision_reject_truncate
BEFORE TRUNCATE ON catalog.proposal_decisions
FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_entity_version_reject_truncate
BEFORE TRUNCATE ON catalog.entity_versions
FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_proposal_entity_link_reject_truncate
BEFORE TRUNCATE ON catalog.proposal_entity_links
FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_source_reference_reject_truncate
BEFORE TRUNCATE ON catalog.source_references
FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_source_observation_reject_truncate
BEFORE TRUNCATE ON catalog.source_observations
FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_publication_receipt_reject_truncate
BEFORE TRUNCATE ON catalog.publication_receipts
FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_media_asset_reject_truncate
BEFORE TRUNCATE ON catalog.media_assets
FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
