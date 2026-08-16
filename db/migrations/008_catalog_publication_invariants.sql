CREATE OR REPLACE FUNCTION catalog.prevent_proposal_content_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.source_system IS DISTINCT FROM OLD.source_system
     OR NEW.source_record_id IS DISTINCT FROM OLD.source_record_id
     OR NEW.source_version IS DISTINCT FROM OLD.source_version
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.schema_version IS DISTINCT FROM OLD.schema_version
     OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by
     OR NEW.payload IS DISTINCT FROM OLD.payload
     OR NEW.payload_sha256 IS DISTINCT FROM OLD.payload_sha256
     OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at THEN
    RAISE EXCEPTION 'catalog proposal identity and payload are immutable'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_proposal_content_immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER catalog_proposal_content_immutable
BEFORE UPDATE ON catalog.publication_proposals
FOR EACH ROW EXECUTE FUNCTION catalog.prevent_proposal_content_mutation();

ALTER TABLE catalog.publication_proposals
ADD CONSTRAINT catalog_proposal_source_identity_unique
UNIQUE (id, source_system, source_record_id, source_version);

ALTER TABLE catalog.source_references
ADD CONSTRAINT catalog_source_reference_origin_matches_proposal
FOREIGN KEY (
  linked_by_proposal_id, source_system, source_record_id, source_version
)
REFERENCES catalog.publication_proposals (
  id, source_system, source_record_id, source_version
)
ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION catalog.reject_immutable_row_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME
    USING ERRCODE = '23514';
END;
$$;

ALTER TABLE catalog.proposal_decisions
ADD CONSTRAINT catalog_proposal_decision_identity_unique
UNIQUE (id, proposal_id);

ALTER TABLE catalog.entity_versions
ADD CONSTRAINT catalog_entity_version_proposal_unique
UNIQUE (entity_id, proposal_id);

ALTER TABLE catalog.proposal_entity_links
ADD CONSTRAINT catalog_proposal_link_decision_matches_proposal
FOREIGN KEY (decision_id, proposal_id)
REFERENCES catalog.proposal_decisions (id, proposal_id)
ON DELETE RESTRICT;

ALTER TABLE catalog.proposal_entity_links
ADD CONSTRAINT catalog_proposal_link_version_exists
FOREIGN KEY (entity_id, proposal_id)
REFERENCES catalog.entity_versions (entity_id, proposal_id)
ON DELETE RESTRICT;

CREATE TRIGGER catalog_proposal_decision_immutable
BEFORE UPDATE OR DELETE ON catalog.proposal_decisions
FOR EACH ROW EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE TRIGGER catalog_entity_version_immutable
BEFORE UPDATE OR DELETE ON catalog.entity_versions
FOR EACH ROW EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE TRIGGER catalog_proposal_entity_link_immutable
BEFORE UPDATE OR DELETE ON catalog.proposal_entity_links
FOR EACH ROW EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE TRIGGER catalog_source_reference_immutable
BEFORE UPDATE OR DELETE ON catalog.source_references
FOR EACH ROW EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE TABLE catalog.source_observations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entity_id uuid NOT NULL REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  proposal_id uuid NOT NULL REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  source_system catalog.proposal_source NOT NULL,
  source_record_id text NOT NULL CHECK (length(source_record_id) BETWEEN 1 AND 255),
  source_entity_ref text NOT NULL CHECK (length(source_entity_ref) BETWEEN 1 AND 255),
  source_version text NOT NULL CHECK (length(source_version) BETWEEN 1 AND 255),
  observed_by uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (proposal_id, source_entity_ref),
  FOREIGN KEY (entity_id, source_system, source_record_id, source_entity_ref)
    REFERENCES catalog.source_references (
      entity_id, source_system, source_record_id, source_entity_ref
    )
    ON DELETE RESTRICT,
  FOREIGN KEY (proposal_id, source_system, source_record_id, source_version)
    REFERENCES catalog.publication_proposals (
      id, source_system, source_record_id, source_version
    )
    ON DELETE RESTRICT
);

CREATE INDEX catalog_source_observations_source_idx
ON catalog.source_observations (
  source_system, source_record_id, source_entity_ref, observed_at DESC
);

CREATE TRIGGER catalog_source_observation_immutable
BEFORE UPDATE OR DELETE ON catalog.source_observations
FOR EACH ROW EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE TABLE catalog.publication_receipts (
  proposal_id uuid PRIMARY KEY REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  result jsonb NOT NULL,
  result_sha256 text NOT NULL CHECK (result_sha256 ~ '^[a-f0-9]{64}$'),
  published_by uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  published_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TRIGGER catalog_publication_receipt_immutable
BEFORE UPDATE OR DELETE ON catalog.publication_receipts
FOR EACH ROW EXECUTE FUNCTION catalog.reject_immutable_row_change();

CREATE OR REPLACE FUNCTION catalog.enforce_proposal_state_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  transition_allowed boolean;
BEGIN
  IF NEW.state = OLD.state THEN
    RETURN NEW;
  END IF;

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
  IF NEW.state = 'ACCEPTED'
     AND NOT EXISTS (
       SELECT 1 FROM catalog.publication_receipts WHERE proposal_id = NEW.id
     ) THEN
    RAISE EXCEPTION 'accepted catalog proposal requires an immutable publication receipt'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_accepted_proposal_receipt';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER catalog_proposal_state_transition
BEFORE UPDATE OF state ON catalog.publication_proposals
FOR EACH ROW EXECUTE FUNCTION catalog.enforce_proposal_state_transition();

CREATE OR REPLACE FUNCTION catalog.prevent_entity_kind_mutation()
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

CREATE OR REPLACE FUNCTION catalog.validate_typed_entity_kind()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  expected_kind catalog.entity_kind;
  actual_kind catalog.entity_kind;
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

CREATE TRIGGER catalog_place_entity_kind
BEFORE INSERT ON catalog.places
FOR EACH ROW EXECUTE FUNCTION catalog.validate_typed_entity_kind();
CREATE TRIGGER catalog_problem_entity_kind
BEFORE INSERT ON catalog.problems
FOR EACH ROW EXECUTE FUNCTION catalog.validate_typed_entity_kind();
CREATE TRIGGER catalog_topo_entity_kind
BEFORE INSERT ON catalog.topos
FOR EACH ROW EXECUTE FUNCTION catalog.validate_typed_entity_kind();

CREATE OR REPLACE FUNCTION catalog.prevent_typed_entity_removal()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.entity_id IS DISTINCT FROM OLD.entity_id THEN
    RAISE EXCEPTION 'catalog typed entity identity is immutable'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_typed_entity_identity_immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER catalog_place_identity_immutable
BEFORE UPDATE OF entity_id OR DELETE ON catalog.places
FOR EACH ROW EXECUTE FUNCTION catalog.prevent_typed_entity_removal();
CREATE TRIGGER catalog_problem_identity_immutable
BEFORE UPDATE OF entity_id OR DELETE ON catalog.problems
FOR EACH ROW EXECUTE FUNCTION catalog.prevent_typed_entity_removal();
CREATE TRIGGER catalog_topo_identity_immutable
BEFORE UPDATE OF entity_id OR DELETE ON catalog.topos
FOR EACH ROW EXECUTE FUNCTION catalog.prevent_typed_entity_removal();

CREATE OR REPLACE FUNCTION catalog.validate_entity_has_typed_row()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  shape_exists boolean;
BEGIN
  shape_exists := CASE NEW.kind
    WHEN 'PLACE' THEN EXISTS (SELECT 1 FROM catalog.places WHERE entity_id = NEW.id)
    WHEN 'PROBLEM' THEN EXISTS (SELECT 1 FROM catalog.problems WHERE entity_id = NEW.id)
    WHEN 'TOPO' THEN EXISTS (SELECT 1 FROM catalog.topos WHERE entity_id = NEW.id)
  END;
  IF NOT shape_exists THEN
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

CREATE OR REPLACE FUNCTION catalog.serialize_and_validate_problem_boulder()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  referenced_kind catalog.place_kind;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('catalog.place-hierarchy.v1', 0));

  IF TG_TABLE_NAME = 'problems' THEN
    SELECT place_kind
    INTO referenced_kind
    FROM catalog.places
    WHERE entity_id = NEW.boulder_entity_id;

    IF referenced_kind IS DISTINCT FROM 'BOULDER'::catalog.place_kind THEN
      RAISE EXCEPTION 'catalog problem must reference a boulder place'
        USING ERRCODE = '23514', CONSTRAINT = 'catalog_problem_requires_boulder';
    END IF;
  ELSIF OLD.place_kind = 'BOULDER'::catalog.place_kind
        AND NEW.place_kind <> 'BOULDER'::catalog.place_kind
        AND EXISTS (
          SELECT 1
          FROM catalog.problems
          WHERE boulder_entity_id = NEW.entity_id
        ) THEN
    RAISE EXCEPTION 'catalog boulder with problems cannot change place kind'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_boulder_kind_referenced';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER catalog_problem_requires_boulder
BEFORE INSERT OR UPDATE OF boulder_entity_id ON catalog.problems
FOR EACH ROW EXECUTE FUNCTION catalog.serialize_and_validate_problem_boulder();

CREATE TRIGGER catalog_boulder_kind_referenced
BEFORE UPDATE OF place_kind ON catalog.places
FOR EACH ROW EXECUTE FUNCTION catalog.serialize_and_validate_problem_boulder();

CREATE OR REPLACE FUNCTION catalog.validate_place_hierarchy()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  cycle_found boolean;
  current_parent_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('catalog.place-hierarchy.v1', 0));
  SELECT parent_entity_id
  INTO current_parent_id
  FROM catalog.places
  WHERE entity_id = NEW.entity_id;

  WITH RECURSIVE ancestors(entity_id) AS (
    SELECT current_parent_id
    WHERE current_parent_id IS NOT NULL
    UNION
    SELECT places.parent_entity_id
    FROM catalog.places AS places
    JOIN ancestors ON ancestors.entity_id = places.entity_id
    WHERE places.parent_entity_id IS NOT NULL
  )
  SELECT EXISTS (
    SELECT 1 FROM ancestors WHERE entity_id = NEW.entity_id
  )
  INTO cycle_found;

  IF cycle_found THEN
    RAISE EXCEPTION 'catalog place hierarchy cannot contain a cycle'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_place_hierarchy_acyclic';
  END IF;
  RETURN NEW;
END;
$$;

CREATE CONSTRAINT TRIGGER catalog_place_hierarchy_acyclic
AFTER INSERT OR UPDATE ON catalog.places
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_place_hierarchy();
