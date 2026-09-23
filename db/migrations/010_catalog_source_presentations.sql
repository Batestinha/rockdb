CREATE TABLE catalog.source_topos (
  entity_id uuid PRIMARY KEY REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  place_entity_id uuid NOT NULL REFERENCES catalog.places(entity_id) ON DELETE RESTRICT,
  canonical_name text NOT NULL CHECK (length(btrim(canonical_name)) BETWEEN 1 AND 240),
  media_checkpoint_id uuid NOT NULL REFERENCES catalog.source_media_checkpoints(id) ON DELETE RESTRICT,
  published_change jsonb NOT NULL CHECK (jsonb_typeof(published_change)='object'
    AND published_change->>'entityKind'='TOPO' AND published_change->>'origin'='ROCKINGEST'
    AND jsonb_array_length(published_change->'lines') BETWEEN 1 AND 250)
);
CREATE TABLE catalog.access_features (
  entity_id uuid PRIMARY KEY REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  place_entity_id uuid NOT NULL REFERENCES catalog.places(entity_id) ON DELETE RESTRICT,
  canonical_name text NOT NULL CHECK (length(btrim(canonical_name)) BETWEEN 1 AND 240),
  feature_kind text NOT NULL CHECK (feature_kind IN ('PARKING','TRAILHEAD','APPROACH','ROAD','SECTOR_MARKER','BOUNDARY','ACCESS','HAZARD')),
  geometry geometry(Geometry,4326) NOT NULL CHECK (ST_IsValid(geometry) AND NOT ST_IsEmpty(geometry)
    AND ST_NDims(geometry)=2 AND GeometryType(geometry) IN ('POINT','LINESTRING','POLYGON')
    AND ST_NPoints(geometry) BETWEEN 1 AND 4096
    AND ST_XMin(Box2D(geometry)) >= -180 AND ST_XMax(Box2D(geometry)) <= 180
    AND ST_YMin(Box2D(geometry)) >= -90 AND ST_YMax(Box2D(geometry)) <= 90),
  uncertainty_metres double precision NOT NULL CHECK (uncertainty_metres >= 0 AND uncertainty_metres <= 10),
  published_change jsonb NOT NULL CHECK (jsonb_typeof(published_change)='object' AND published_change->>'entityKind'='ACCESS_FEATURE'),
  CHECK (CASE feature_kind WHEN 'PARKING' THEN GeometryType(geometry)='POINT'
    WHEN 'TRAILHEAD' THEN GeometryType(geometry)='POINT' WHEN 'SECTOR_MARKER' THEN GeometryType(geometry)='POINT'
    WHEN 'APPROACH' THEN GeometryType(geometry)='LINESTRING' WHEN 'ROAD' THEN GeometryType(geometry)='LINESTRING'
    WHEN 'BOUNDARY' THEN GeometryType(geometry)='POLYGON' ELSE true END)
);
CREATE INDEX catalog_access_feature_geometry_idx ON catalog.access_features USING gist(geometry);
CREATE TABLE catalog.access_maps (
  entity_id uuid PRIMARY KEY REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  place_entity_id uuid NOT NULL REFERENCES catalog.places(entity_id) ON DELETE RESTRICT,
  canonical_name text NOT NULL CHECK (length(btrim(canonical_name)) BETWEEN 1 AND 240),
  media_checkpoint_id uuid NOT NULL REFERENCES catalog.source_media_checkpoints(id) ON DELETE RESTRICT,
  geography_state text NOT NULL CHECK (geography_state IN ('image_only','georeference_accepted')),
  published_change jsonb NOT NULL CHECK (jsonb_typeof(published_change)='object'
    AND published_change->>'entityKind'='ACCESS_MAP'
    AND jsonb_array_length(published_change->'items') BETWEEN 1 AND 250)
);
CREATE TABLE catalog.place_context (
  entity_id uuid PRIMARY KEY REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  place_entity_id uuid NOT NULL REFERENCES catalog.places(entity_id) ON DELETE RESTRICT,
  canonical_name text NOT NULL CHECK (length(btrim(canonical_name)) BETWEEN 1 AND 240),
  observation_kind text NOT NULL CHECK (observation_kind IN ('ATTRIBUTE','RATING','CHART')),
  published_change jsonb NOT NULL CHECK (jsonb_typeof(published_change)='object' AND published_change->>'entityKind'='PLACE_CONTEXT')
);
CREATE INDEX catalog_source_topo_place_idx ON catalog.source_topos(place_entity_id);
CREATE INDEX catalog_access_feature_place_idx ON catalog.access_features(place_entity_id);
CREATE INDEX catalog_access_map_place_idx ON catalog.access_maps(place_entity_id);
CREATE INDEX catalog_place_context_place_idx ON catalog.place_context(place_entity_id);

CREATE TABLE catalog.source_presentation_references (
  entity_id uuid NOT NULL,
  entity_version integer NOT NULL,
  reference_key text NOT NULL CHECK (length(reference_key) BETWEEN 1 AND 255),
  target_entity_id uuid NOT NULL,
  target_entity_version integer NOT NULL,
  PRIMARY KEY(entity_id,entity_version,reference_key),
  FOREIGN KEY(entity_id,entity_version) REFERENCES catalog.entity_versions(entity_id,version) ON DELETE RESTRICT,
  FOREIGN KEY(target_entity_id,target_entity_version) REFERENCES catalog.entity_versions(entity_id,version) ON DELETE RESTRICT,
  CHECK (entity_id<>target_entity_id)
);

CREATE OR REPLACE FUNCTION catalog.validate_typed_entity_kind()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expected_kind text; actual_kind text;
BEGIN
  expected_kind := CASE TG_TABLE_NAME WHEN 'places' THEN 'PLACE' WHEN 'problems' THEN 'PROBLEM'
    WHEN 'topos' THEN 'TOPO' WHEN 'source_topos' THEN 'TOPO' WHEN 'routes' THEN 'ROUTE' WHEN 'pitches' THEN 'PITCH'
    WHEN 'access_features' THEN 'ACCESS_FEATURE' WHEN 'access_maps' THEN 'ACCESS_MAP' WHEN 'place_context' THEN 'PLACE_CONTEXT' END;
  SELECT kind::text INTO actual_kind FROM catalog.entities WHERE id=NEW.entity_id;
  IF actual_kind IS DISTINCT FROM expected_kind OR expected_kind IS NULL THEN
    RAISE EXCEPTION 'catalog typed row does not match entity kind' USING ERRCODE='23514', CONSTRAINT='catalog_typed_entity_kind';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION catalog.assert_entity_shape(target_entity_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE expected_kind text; actual_kinds text[];
BEGIN
  SELECT kind::text INTO expected_kind FROM catalog.entities WHERE id=target_entity_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT array_agg(shape.kind) INTO actual_kinds FROM (
    SELECT 'PLACE' AS kind FROM catalog.places WHERE entity_id=target_entity_id
    UNION ALL SELECT 'PROBLEM' FROM catalog.problems WHERE entity_id=target_entity_id
    UNION ALL SELECT 'TOPO' FROM catalog.topos WHERE entity_id=target_entity_id
    UNION ALL SELECT 'TOPO' FROM catalog.source_topos WHERE entity_id=target_entity_id
    UNION ALL SELECT 'ROUTE' FROM catalog.routes WHERE entity_id=target_entity_id
    UNION ALL SELECT 'PITCH' FROM catalog.pitches WHERE entity_id=target_entity_id
    UNION ALL SELECT 'ACCESS_FEATURE' FROM catalog.access_features WHERE entity_id=target_entity_id
    UNION ALL SELECT 'ACCESS_MAP' FROM catalog.access_maps WHERE entity_id=target_entity_id
    UNION ALL SELECT 'PLACE_CONTEXT' FROM catalog.place_context WHERE entity_id=target_entity_id
  ) shape;
  IF actual_kinds IS DISTINCT FROM ARRAY[expected_kind] THEN
    RAISE EXCEPTION 'catalog entity requires exactly one matching typed row'
      USING ERRCODE='23514', CONSTRAINT='catalog_entity_typed_shape_required';
  END IF;
END;
$$;

CREATE FUNCTION catalog.validate_source_presentation()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE entity catalog.entities%ROWTYPE; entity_version catalog.entity_versions%ROWTYPE;
  change jsonb; checkpoint catalog.source_media_checkpoints%ROWTYPE;
BEGIN
  SELECT * INTO entity FROM catalog.entities WHERE id=NEW.entity_id;
  SELECT * INTO entity_version FROM catalog.entity_versions WHERE entity_id=NEW.entity_id AND version=entity.current_version;
  change := NEW.published_change;
  IF entity.visibility <> 'MEMBERS' OR entity_version.snapshot->'change' IS DISTINCT FROM change
    OR entity_version.snapshot->>'sourceSystem' IS DISTINCT FROM 'CLIMBING_INGEST'
    OR change->>'visibility' IS DISTINCT FROM 'MEMBERS'
    OR change->'place'->>'catalogEntityId' IS DISTINCT FROM NEW.place_entity_id::text
    OR change->>'name' IS DISTINCT FROM NEW.canonical_name
    OR NOT EXISTS (
      SELECT 1 FROM catalog.source_evidence_verifications ev
      WHERE ev.proposal_id=entity_version.proposal_id AND ev.local_ref=change->>'localRef'
        AND ev.evidence->'review'=change->'review'
        AND ev.evidence_sha256=entity_version.snapshot->'resolvedReferences'->>'sourceEvidenceSha256'
    ) THEN
    RAISE EXCEPTION 'source presentation requires member visibility, exact evidence and version history'
      USING ERRCODE='23514', CONSTRAINT='catalog_source_presentation_binding';
  END IF;
  IF TG_TABLE_NAME IN ('source_topos','access_maps') THEN
    SELECT * INTO checkpoint FROM catalog.source_media_checkpoints WHERE id=NEW.media_checkpoint_id;
    IF checkpoint.id IS NULL OR checkpoint.proposal_id IS DISTINCT FROM entity_version.proposal_id
      OR checkpoint.local_ref IS DISTINCT FROM change->>'localRef'
      OR (checkpoint.copy_request->'source') - ARRAY['kind','snapshotId','subjectId','interpretationStampId','proposalPayloadSha256','sealedEvidenceSha256','objectKey']
        IS DISTINCT FROM change->'raster' THEN
      RAISE EXCEPTION 'source raster requires its exact verified media checkpoint'
        USING ERRCODE='23514', CONSTRAINT='catalog_source_presentation_binding';
    END IF;
  ELSIF TG_TABLE_NAME='access_features' THEN
    IF NOT ST_Equals(NEW.geometry,ST_SetSRID(ST_GeomFromGeoJSON(change->'geometry'),4326))
      OR NEW.uncertainty_metres IS DISTINCT FROM (change->>'uncertaintyMeters')::double precision
      OR NEW.feature_kind IS DISTINCT FROM change->>'featureKind' THEN
      RAISE EXCEPTION 'geographic feature must match its reviewed proposal'
        USING ERRCODE='23514', CONSTRAINT='catalog_source_presentation_binding';
    END IF;
  ELSIF TG_TABLE_NAME='place_context' AND NEW.observation_kind IS DISTINCT FROM change->'observation'->>'kind' THEN
    RAISE EXCEPTION 'place observation kind must match its reviewed proposal'
      USING ERRCODE='23514', CONSTRAINT='catalog_source_presentation_binding';
  END IF;
  IF TG_TABLE_NAME='access_maps' THEN
    IF NEW.geography_state IS DISTINCT FROM change->'geography'->>'state'
      OR (NEW.geography_state='image_only' AND change->'geography' <> '{"state":"image_only"}'::jsonb) THEN
      RAISE EXCEPTION 'image-only maps cannot carry implied geographic alignment'
        USING ERRCODE='23514', CONSTRAINT='catalog_source_presentation_binding';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- Keep source-derived records member-only even if entities are updated directly.
CREATE FUNCTION catalog.validate_source_entity_visibility()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.visibility <> 'MEMBERS' AND (NEW.kind::text IN ('ACCESS_FEATURE','ACCESS_MAP','PLACE_CONTEXT')
    OR EXISTS (SELECT 1 FROM catalog.source_topos WHERE entity_id=NEW.id)) THEN
    RAISE EXCEPTION 'Rockingest-derived evidence is member-only'
      USING ERRCODE='23514', CONSTRAINT='catalog_source_member_visibility';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER catalog_source_entity_visibility BEFORE INSERT OR UPDATE ON catalog.entities
  FOR EACH ROW EXECUTE FUNCTION catalog.validate_source_entity_visibility();

DO $$ DECLARE name text; BEGIN
  FOREACH name IN ARRAY ARRAY['source_topos','access_features','access_maps','place_context'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OF entity_id ON catalog.%I FOR EACH ROW EXECUTE FUNCTION catalog.validate_typed_entity_kind()', 'catalog_'||name||'_entity_kind', name);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OF entity_id ON catalog.%I FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change()', 'catalog_'||name||'_id_immutable', name);
    EXECUTE format('CREATE CONSTRAINT TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON catalog.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION catalog.validate_entity_shape_after_typed_change()', 'catalog_'||name||'_shape_required', name);
    EXECUTE format('CREATE CONSTRAINT TRIGGER %I AFTER INSERT OR UPDATE ON catalog.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION catalog.validate_source_presentation()', 'catalog_'||name||'_publication_valid', name);
    EXECUTE format('REVOKE ALL ON catalog.%I FROM PUBLIC', name);
    EXECUTE format('GRANT SELECT ON catalog.%I TO rockdb_api_read', name);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE ON catalog.%I TO rockdb_api_write', name);
  END LOOP;
END $$;
CREATE TRIGGER catalog_source_presentation_reference_immutable BEFORE UPDATE OR DELETE ON catalog.source_presentation_references
  FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_source_presentation_reference_reject_truncate BEFORE TRUNCATE ON catalog.source_presentation_references
  FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
REVOKE ALL ON catalog.source_presentation_references FROM PUBLIC;
GRANT SELECT ON catalog.source_presentation_references TO rockdb_api_read;
GRANT SELECT,INSERT ON catalog.source_presentation_references TO rockdb_api_write;
REVOKE ALL ON FUNCTION catalog.validate_source_presentation(), catalog.validate_source_entity_visibility() FROM PUBLIC;
