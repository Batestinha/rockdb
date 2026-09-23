-- 006 is already deployed as runtime_extension_schema_usage. Catalog V2
-- therefore starts at the next unused number; retained proposals are unchanged.
ALTER TYPE catalog.entity_kind ADD VALUE 'ROUTE';
ALTER TYPE catalog.entity_kind ADD VALUE 'PITCH';
ALTER TYPE catalog.place_kind ADD VALUE 'WALL';

CREATE TABLE catalog.routes (
  entity_id uuid PRIMARY KEY REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  place_entity_id uuid NOT NULL REFERENCES catalog.places(entity_id) ON DELETE RESTRICT,
  route_type text NOT NULL CHECK (route_type IN ('SPORT', 'MULTIPITCH')),
  canonical_name text NOT NULL CHECK (length(btrim(canonical_name)) BETWEEN 1 AND 240),
  grade_system text CHECK (grade_system IS NULL OR length(btrim(grade_system)) BETWEEN 1 AND 50),
  grade_value text CHECK (grade_value IS NULL OR length(btrim(grade_value)) BETWEEN 1 AND 50),
  length_metres double precision CHECK (length_metres > 0 AND length_metres <= 100000),
  description text CHECK (description IS NULL OR length(description) <= 10000),
  CHECK ((grade_system IS NULL) = (grade_value IS NULL)),
  search_document tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', coalesce(canonical_name, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(description, '')), 'B')
  ) STORED
);
CREATE INDEX catalog_routes_place_idx ON catalog.routes(place_entity_id);
CREATE INDEX catalog_routes_name_trgm_idx ON catalog.routes USING gin(canonical_name gin_trgm_ops);
CREATE INDEX catalog_routes_search_idx ON catalog.routes USING gin(search_document);

CREATE TABLE catalog.pitches (
  entity_id uuid PRIMARY KEY REFERENCES catalog.entities(id) ON DELETE RESTRICT,
  route_entity_id uuid NOT NULL REFERENCES catalog.routes(entity_id) ON DELETE RESTRICT,
  pitch_number integer NOT NULL CHECK (pitch_number BETWEEN 1 AND 1000),
  canonical_name text CHECK (canonical_name IS NULL OR length(btrim(canonical_name)) BETWEEN 1 AND 240),
  grade_system text CHECK (grade_system IS NULL OR length(btrim(grade_system)) BETWEEN 1 AND 50),
  grade_value text CHECK (grade_value IS NULL OR length(btrim(grade_value)) BETWEEN 1 AND 50),
  length_metres double precision CHECK (length_metres > 0 AND length_metres <= 10000),
  description text CHECK (description IS NULL OR length(description) <= 10000),
  CHECK ((grade_system IS NULL) = (grade_value IS NULL)),
  UNIQUE(route_entity_id, pitch_number) DEFERRABLE INITIALLY DEFERRED,
  search_document tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', coalesce(canonical_name, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(description, '')), 'B')
  ) STORED
);
CREATE INDEX catalog_pitches_name_trgm_idx ON catalog.pitches USING gin(canonical_name gin_trgm_ops);
CREATE INDEX catalog_pitches_search_idx ON catalog.pitches USING gin(search_document);

CREATE OR REPLACE FUNCTION catalog.validate_typed_entity_kind()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expected_kind text; actual_kind text;
BEGIN
  expected_kind := CASE TG_TABLE_NAME
    WHEN 'places' THEN 'PLACE' WHEN 'problems' THEN 'PROBLEM' WHEN 'topos' THEN 'TOPO'
    WHEN 'routes' THEN 'ROUTE' WHEN 'pitches' THEN 'PITCH' END;
  SELECT kind::text INTO actual_kind FROM catalog.entities WHERE id = NEW.entity_id;
  IF actual_kind IS DISTINCT FROM expected_kind OR expected_kind IS NULL THEN
    RAISE EXCEPTION 'catalog typed row does not match entity kind'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_typed_entity_kind';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION catalog.assert_entity_shape(target_entity_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE expected_kind text; actual_kinds text[];
BEGIN
  SELECT kind::text INTO expected_kind FROM catalog.entities WHERE id = target_entity_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT array_agg(shape.kind) INTO actual_kinds FROM (
    SELECT 'PLACE' AS kind FROM catalog.places WHERE entity_id = target_entity_id
    UNION ALL SELECT 'PROBLEM' FROM catalog.problems WHERE entity_id = target_entity_id
    UNION ALL SELECT 'TOPO' FROM catalog.topos WHERE entity_id = target_entity_id
    UNION ALL SELECT 'ROUTE' FROM catalog.routes WHERE entity_id = target_entity_id
    UNION ALL SELECT 'PITCH' FROM catalog.pitches WHERE entity_id = target_entity_id
  ) shape;
  IF actual_kinds IS DISTINCT FROM ARRAY[expected_kind] THEN
    RAISE EXCEPTION 'catalog entity requires exactly one matching typed row'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_entity_typed_shape_required';
  END IF;
END;
$$;
CREATE OR REPLACE FUNCTION catalog.validate_entity_has_typed_row()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM catalog.assert_entity_shape(NEW.id);
  RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION catalog.validate_entity_shape_after_typed_change()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM catalog.assert_entity_shape(CASE WHEN TG_OP = 'DELETE' THEN OLD.entity_id ELSE NEW.entity_id END);
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER catalog_route_entity_kind BEFORE INSERT OR UPDATE OF entity_id ON catalog.routes
FOR EACH ROW EXECUTE FUNCTION catalog.validate_typed_entity_kind();
CREATE TRIGGER catalog_pitch_entity_kind BEFORE INSERT OR UPDATE OF entity_id ON catalog.pitches
FOR EACH ROW EXECUTE FUNCTION catalog.validate_typed_entity_kind();
CREATE TRIGGER catalog_route_entity_id_immutable BEFORE UPDATE OF entity_id ON catalog.routes
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_pitch_entity_id_immutable BEFORE UPDATE OF entity_id ON catalog.pitches
FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE CONSTRAINT TRIGGER catalog_route_typed_shape_required
AFTER INSERT OR UPDATE OR DELETE ON catalog.routes DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_entity_shape_after_typed_change();
CREATE CONSTRAINT TRIGGER catalog_pitch_typed_shape_required
AFTER INSERT OR UPDATE OR DELETE ON catalog.pitches DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION catalog.validate_entity_shape_after_typed_change();

CREATE FUNCTION catalog.validate_route_relationships()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_kind text;
BEGIN
  -- Use the publication lock for direct SQL too, so a parent-kind change
  -- cannot race the creation of a route or pitch that depends on that kind.
  PERFORM pg_advisory_xact_lock(hashtextextended('catalog.place-hierarchy.v1', 0));
  IF TG_TABLE_NAME = 'routes' THEN
    SELECT place_kind::text INTO target_kind FROM catalog.places WHERE entity_id = NEW.place_entity_id;
    IF target_kind IS NULL OR target_kind NOT IN ('CRAG', 'SECTOR', 'WALL') THEN
      RAISE EXCEPTION 'catalog route requires a crag, sector or wall'
        USING ERRCODE = '23514', CONSTRAINT = 'catalog_route_requires_climbing_place';
    END IF;
    IF NEW.route_type <> 'MULTIPITCH' AND EXISTS (
      SELECT 1 FROM catalog.pitches WHERE route_entity_id = NEW.entity_id
    ) THEN
      RAISE EXCEPTION 'a route with pitches must remain multipitch'
        USING ERRCODE = '23514', CONSTRAINT = 'catalog_pitch_requires_multipitch_route';
    END IF;
  ELSIF TG_TABLE_NAME = 'pitches' THEN
    SELECT route_type INTO target_kind FROM catalog.routes WHERE entity_id = NEW.route_entity_id;
    IF target_kind IS DISTINCT FROM 'MULTIPITCH' THEN
      RAISE EXCEPTION 'catalog pitch requires a multipitch route'
        USING ERRCODE = '23514', CONSTRAINT = 'catalog_pitch_requires_multipitch_route';
    END IF;
  ELSIF NEW.place_kind::text NOT IN ('CRAG', 'SECTOR', 'WALL') AND EXISTS (
    SELECT 1 FROM catalog.routes WHERE place_entity_id = NEW.entity_id
  ) THEN
    RAISE EXCEPTION 'a place with routes must remain a crag, sector or wall'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_route_requires_climbing_place';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER catalog_route_relationships BEFORE INSERT OR UPDATE OF place_entity_id, route_type ON catalog.routes
FOR EACH ROW EXECUTE FUNCTION catalog.validate_route_relationships();
CREATE TRIGGER catalog_pitch_relationships BEFORE INSERT OR UPDATE OF route_entity_id ON catalog.pitches
FOR EACH ROW EXECUTE FUNCTION catalog.validate_route_relationships();
CREATE TRIGGER catalog_route_parent_kind_referenced BEFORE UPDATE OF place_kind ON catalog.places
FOR EACH ROW EXECUTE FUNCTION catalog.validate_route_relationships();

REVOKE ALL ON catalog.routes, catalog.pitches FROM PUBLIC;
GRANT SELECT ON catalog.routes, catalog.pitches TO rockdb_api_read;
GRANT SELECT, INSERT, UPDATE ON catalog.routes, catalog.pitches TO rockdb_api_write;
REVOKE ALL ON FUNCTION catalog.assert_entity_shape(uuid), catalog.validate_route_relationships() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog.assert_entity_shape(uuid) TO rockdb_api_write;
