-- New V1 intake is explicit. Historical V1 envelopes and archival decisions are untouched.
CREATE TABLE catalog.active_v1_proposals (
  proposal_id uuid PRIMARY KEY REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  intake_contract text NOT NULL CHECK (intake_contract='topomare.rockdb.catalog-proposal-envelope.v1'),
  activated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION catalog.validate_active_v1_proposal()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE proposal catalog.publication_proposals%ROWTYPE;
BEGIN
  SELECT * INTO proposal FROM catalog.publication_proposals WHERE id=NEW.proposal_id;
  IF proposal.schema_version IS DISTINCT FROM 1 OR proposal.source_system IS DISTINCT FROM 'CLIMBING_INGEST'
    OR proposal.state IS DISTINCT FROM 'SUBMITTED' OR jsonb_array_length(proposal.payload->'changes') IS DISTINCT FROM 1
    OR proposal.payload->'changes'->0->>'entityKind' NOT IN ('PLACE','PROBLEM')
    OR proposal.submitted_at < transaction_timestamp() THEN
    RAISE EXCEPTION 'active V1 requires newly received one-subject Rockingest intake'
      USING ERRCODE='23514', CONSTRAINT='catalog_explicit_v1_intake';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER catalog_active_v1_valid BEFORE INSERT ON catalog.active_v1_proposals
  FOR EACH ROW EXECUTE FUNCTION catalog.validate_active_v1_proposal();
CREATE TRIGGER catalog_active_v1_immutable BEFORE UPDATE OR DELETE ON catalog.active_v1_proposals
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_active_v1_reject_truncate BEFORE TRUNCATE ON catalog.active_v1_proposals
  FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
REVOKE ALL ON catalog.active_v1_proposals FROM PUBLIC;
GRANT SELECT,INSERT ON catalog.active_v1_proposals TO rockdb_api_write;
REVOKE ALL ON FUNCTION catalog.validate_active_v1_proposal() FROM PUBLIC;

CREATE VIEW catalog.source_presentations AS
  SELECT entity_id,place_entity_id,canonical_name,media_checkpoint_id,published_change FROM catalog.source_topos
  UNION ALL SELECT entity_id,place_entity_id,canonical_name,media_checkpoint_id,published_change FROM catalog.access_maps
  UNION ALL SELECT entity_id,place_entity_id,canonical_name,NULL::uuid,published_change FROM catalog.access_features
  UNION ALL SELECT entity_id,place_entity_id,canonical_name,NULL::uuid,published_change FROM catalog.place_context;
REVOKE ALL ON catalog.source_presentations FROM PUBLIC;
GRANT SELECT ON catalog.source_presentations TO rockdb_api_read,rockdb_api_write;

CREATE FUNCTION catalog.validate_current_source_version()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_id uuid; current_entity catalog.entities%ROWTYPE; current_change jsonb; current_snapshot jsonb;
BEGIN
  IF TG_TABLE_NAME='entities' THEN target_id := NEW.id; ELSE target_id := NEW.entity_id; END IF;
  SELECT * INTO current_entity FROM catalog.entities WHERE id=target_id;
  SELECT published_change INTO current_change FROM catalog.source_presentations WHERE entity_id=target_id;
  IF current_change IS NULL THEN RETURN NEW; END IF;
  SELECT snapshot INTO current_snapshot FROM catalog.entity_versions
    WHERE entity_id=target_id AND version=current_entity.current_version;
  IF current_entity.visibility <> 'MEMBERS' OR current_snapshot->'change' IS DISTINCT FROM current_change
    OR current_snapshot->>'sourceSystem' IS DISTINCT FROM 'CLIMBING_INGEST' THEN
    RAISE EXCEPTION 'current source presentation must match its immutable publication version'
      USING ERRCODE='23514', CONSTRAINT='catalog_source_presentation_binding';
  END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER catalog_source_current_version_after_entity
  AFTER INSERT OR UPDATE ON catalog.entities DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION catalog.validate_current_source_version();
CREATE CONSTRAINT TRIGGER catalog_source_current_version_after_snapshot
  AFTER INSERT ON catalog.entity_versions DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION catalog.validate_current_source_version();
REVOKE ALL ON FUNCTION catalog.validate_current_source_version() FROM PUBLIC;
