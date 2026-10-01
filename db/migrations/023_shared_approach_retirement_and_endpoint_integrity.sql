-- Retirement preserves every published component and the original proposal.
CREATE TABLE catalog.shared_approach_retirements(
  approach_entity_id uuid PRIMARY KEY REFERENCES catalog.shared_approaches(entity_id) ON DELETE RESTRICT,
  proposal_id uuid NOT NULL REFERENCES catalog.publication_proposals(id) ON DELETE RESTRICT,
  catalog_version integer NOT NULL CHECK(catalog_version>1),
  retired_at timestamptz NOT NULL,
  reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 2000),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER catalog_shared_approach_retirements_immutable BEFORE UPDATE OR DELETE
  ON catalog.shared_approach_retirements FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_shared_approach_retirements_no_truncate BEFORE TRUNCATE
  ON catalog.shared_approach_retirements FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
REVOKE ALL ON catalog.shared_approach_retirements FROM PUBLIC;
GRANT SELECT ON catalog.shared_approach_retirements TO rockdb_api_read;
GRANT SELECT,INSERT ON catalog.shared_approach_retirements TO rockdb_api_write;

CREATE INDEX catalog_shared_approach_entry_idx ON catalog.shared_approach_paths(entry_entity_id)
  WHERE retired_at IS NULL;
CREATE INDEX catalog_shared_approach_parking_idx ON catalog.rockdev_access_features(parking_entity_id)
  WHERE shared_schema_version=4;

-- Deferred checks allow a proposal to move an endpoint and update all affected
-- paths together. A partial update cannot leave a published approach broken.
CREATE FUNCTION catalog.check_shared_approach_endpoints(approach_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM catalog.shared_approaches a JOIN catalog.entities e ON e.id=a.entity_id
      WHERE a.entity_id=approach_id AND e.state='PUBLISHED') THEN RETURN; END IF;
  IF NOT EXISTS(SELECT 1 FROM catalog.sector_shared_approaches WHERE approach_entity_id=approach_id AND retired_at IS NULL)
    OR EXISTS(SELECT 1 FROM catalog.sector_shared_approaches own
      JOIN catalog.shared_approach_paths path ON path.approach_entity_id=own.approach_entity_id AND path.path_id=own.path_id
      JOIN catalog.rockdev_access_features a ON a.entity_id=own.approach_entity_id
      JOIN catalog.rockdev_access_features parking ON parking.entity_id=a.parking_entity_id
      JOIN catalog.entities parking_entity ON parking_entity.id=parking.entity_id
      JOIN catalog.rockdev_access_features entry ON entry.entity_id=path.entry_entity_id
      JOIN catalog.entities entry_entity ON entry_entity.id=entry.entity_id
      JOIN catalog.places sector ON sector.entity_id=own.sector_entity_id
      JOIN catalog.entities sector_entity ON sector_entity.id=sector.entity_id
      WHERE own.approach_entity_id=approach_id AND own.retired_at IS NULL AND (
        path.retired_at IS NOT NULL OR parking.feature_kind<>'PARKING' OR entry.feature_kind<>'SECTOR_MARKER'
        OR entry.place_entity_id IS DISTINCT FROM own.sector_entity_id OR sector.place_kind<>'SECTOR'
        OR parking_entity.state<>'PUBLISHED' OR entry_entity.state<>'PUBLISHED' OR sector_entity.state<>'PUBLISHED'
        OR public.ST_X(public.ST_StartPoint(path.geometry)) IS DISTINCT FROM public.ST_X(parking.geometry)
        OR public.ST_Y(public.ST_StartPoint(path.geometry)) IS DISTINCT FROM public.ST_Y(parking.geometry)
        OR public.ST_X(public.ST_EndPoint(path.geometry)) IS DISTINCT FROM public.ST_X(entry.geometry)
        OR public.ST_Y(public.ST_EndPoint(path.geometry)) IS DISTINCT FROM public.ST_Y(entry.geometry))) THEN
    RAISE EXCEPTION 'Update every affected approach path with its parking and owning Sector entry, or retire the approach'
      USING ERRCODE='23514',CONSTRAINT='catalog_shared_approach_endpoint_integrity';
  END IF;
END $$;
REVOKE ALL ON FUNCTION catalog.check_shared_approach_endpoints(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog.check_shared_approach_endpoints(uuid) TO rockdb_api_write;

CREATE FUNCTION catalog.enforce_shared_approach_endpoints() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE changed_id uuid; approach_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('catalog-shared-approach-write.v4',0));
  IF TG_TABLE_NAME IN('shared_approach_paths','sector_shared_approaches') THEN
    changed_id:=NEW.approach_entity_id;
  ELSIF TG_TABLE_NAME='entities' THEN changed_id:=NEW.id;
  ELSE changed_id:=NEW.entity_id;
  END IF;
  FOR approach_id IN SELECT a.entity_id FROM catalog.shared_approaches a
    JOIN catalog.rockdev_access_features feature ON feature.entity_id=a.entity_id
    WHERE a.entity_id=changed_id OR feature.parking_entity_id=changed_id
      OR EXISTS(SELECT 1 FROM catalog.shared_approach_paths p WHERE p.approach_entity_id=a.entity_id
        AND p.entry_entity_id=changed_id AND p.retired_at IS NULL)
      OR EXISTS(SELECT 1 FROM catalog.sector_shared_approaches own WHERE own.approach_entity_id=a.entity_id
        AND own.sector_entity_id=changed_id AND own.retired_at IS NULL)
    ORDER BY a.entity_id LOOP
    PERFORM catalog.check_shared_approach_endpoints(approach_id);
  END LOOP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION catalog.enforce_shared_approach_endpoints() FROM PUBLIC;
DO $$ DECLARE table_name text; BEGIN
  FOREACH table_name IN ARRAY ARRAY['entities','rockdev_access_features','shared_approaches',
    'shared_approach_paths','sector_shared_approaches'] LOOP
    EXECUTE format('CREATE CONSTRAINT TRIGGER %I AFTER INSERT OR UPDATE ON catalog.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION catalog.enforce_shared_approach_endpoints()',
      table_name||'_shared_endpoint_integrity',table_name);
  END LOOP;
END $$;

CREATE FUNCTION catalog.protect_shared_approach_retirement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.state='PUBLISHED' AND EXISTS(SELECT 1 FROM catalog.shared_approach_retirements WHERE approach_entity_id=NEW.id) THEN
    RAISE EXCEPTION 'A retired shared approach keeps its canonical identity and history';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION catalog.protect_shared_approach_retirement() FROM PUBLIC;
CREATE TRIGGER catalog_shared_approach_retirement_permanent BEFORE UPDATE OF state ON catalog.entities
  FOR EACH ROW EXECUTE FUNCTION catalog.protect_shared_approach_retirement();
