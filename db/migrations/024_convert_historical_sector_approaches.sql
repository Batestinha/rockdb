-- This changes the representation of accepted single-Sector access only.
-- Existing canonical IDs, entity versions, proposals and receipts are retained.
CREATE TABLE catalog.legacy_approach_migrations(
  entity_id uuid PRIMARY KEY REFERENCES catalog.rockdev_access_features(entity_id) ON DELETE RESTRICT,
  original_version integer NOT NULL CHECK(original_version>0),
  disposition text NOT NULL CHECK(disposition IN('CONVERTED','SECTOR_REASSIGNMENT_REQUIRED','NEEDS_REPAIR','RETIRED_HISTORY')),
  original_payload jsonb NOT NULL CHECK(jsonb_typeof(original_payload)='object'),
  original_sha256 text NOT NULL CHECK(original_sha256=catalog.canonical_json_sha256(original_payload)),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER catalog_legacy_approach_migrations_immutable BEFORE UPDATE OR DELETE
  ON catalog.legacy_approach_migrations FOR EACH ROW EXECUTE FUNCTION rockdb.reject_immutable_row_change();
CREATE TRIGGER catalog_legacy_approach_migrations_no_truncate BEFORE TRUNCATE
  ON catalog.legacy_approach_migrations FOR EACH STATEMENT EXECUTE FUNCTION rockdb.reject_immutable_row_change();
REVOKE ALL ON catalog.legacy_approach_migrations FROM PUBLIC;
GRANT SELECT ON catalog.legacy_approach_migrations TO rockdb_api_read;

CREATE FUNCTION catalog.convert_historical_sector_approaches() RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE route record; entry record; parking record; source record; original jsonb; payload jsonb; coordinates jsonb;
  characters jsonb; disposition text; path_id uuid; segment_id uuid; native_id uuid; distance_metres double precision;
  converted integer:=0; retained integer:=0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('catalog-shared-approach-write.v4',0));
  FOR route IN SELECT f.*,e.current_version,e.state FROM catalog.rockdev_access_features f
    JOIN catalog.entities e ON e.id=f.entity_id WHERE f.feature_kind='APPROACH' AND f.shared_schema_version IS NULL
    AND NOT EXISTS(SELECT 1 FROM catalog.legacy_approach_migrations m WHERE m.entity_id=f.entity_id)
    ORDER BY f.entity_id FOR UPDATE OF f LOOP
    original:=to_jsonb(route)-'geometry'||jsonb_build_object('geometry',public.ST_AsGeoJSON(route.geometry,15)::jsonb,
      'characteristics',(SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.key),'[]'::jsonb)
        FROM catalog.entity_characteristics c WHERE c.entity_id=route.entity_id));
    disposition:=CASE WHEN route.state<>'PUBLISHED' THEN 'RETIRED_HISTORY'
      WHEN route.published_change->'destination'->>'kind'='BOULDER' THEN 'SECTOR_REASSIGNMENT_REQUIRED' ELSE 'NEEDS_REPAIR' END;
    IF route.state='PUBLISHED' AND route.published_change->'destination'->>'kind'='SECTOR_ACCESS_POINT'
      AND route.direction IN('BOTH','PARKING_TO_PLACE') THEN
      SELECT f.*,e.current_version,e.state,sector.state sector_state,place.place_kind,sector.current_version sector_version
        INTO entry FROM catalog.rockdev_access_features f JOIN catalog.entities e ON e.id=f.entity_id
        JOIN catalog.places place ON place.entity_id=f.place_entity_id JOIN catalog.entities sector ON sector.id=place.entity_id
        WHERE f.entity_id=route.destination_entity_id;
      SELECT f.*,e.current_version,e.state INTO parking FROM catalog.rockdev_access_features f
        JOIN catalog.entities e ON e.id=f.entity_id WHERE f.entity_id=route.parking_entity_id;
      SELECT v.proposal_id,v.published_at,s.source_entity_ref INTO source FROM catalog.entity_versions v
        JOIN catalog.publication_proposals p ON p.id=v.proposal_id
        JOIN catalog.source_references s ON s.entity_id=v.entity_id AND s.source_system='ROCKDEV'
        WHERE v.entity_id=route.entity_id AND v.version=route.current_version
          AND s.source_entity_ref ~ '^access:approach:[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'
        ORDER BY s.source_entity_ref LIMIT 1;
      coordinates:=public.ST_AsGeoJSON(route.geometry,15)::jsonb->'coordinates';
      distance_metres:=public.ST_Length(route.geometry::public.geography,false);
      IF entry.feature_kind='SECTOR_MARKER' AND entry.place_kind='SECTOR' AND entry.state='PUBLISHED' AND entry.sector_state='PUBLISHED'
        AND parking.feature_kind='PARKING' AND parking.state='PUBLISHED' AND source.proposal_id IS NOT NULL
        AND (SELECT count(DISTINCT s.source_entity_ref) FROM catalog.source_references s
          WHERE s.entity_id=route.entity_id AND s.source_system='ROCKDEV' AND s.source_entity_ref LIKE 'access:approach:%')=1
        AND EXISTS(WITH RECURSIVE ancestors(entity_id,parent_entity_id) AS(
          SELECT entity_id,parent_entity_id FROM catalog.places WHERE entity_id=entry.place_entity_id
          UNION ALL SELECT p.entity_id,p.parent_entity_id FROM catalog.places p JOIN ancestors a ON a.parent_entity_id=p.entity_id)
          SELECT 1 FROM catalog.rockdev_parking_served_places link JOIN ancestors a ON a.entity_id=link.place_entity_id
          WHERE link.parking_entity_id=parking.entity_id)
        AND coordinates->0=public.ST_AsGeoJSON(parking.geometry,15)::jsonb->'coordinates'
        AND coordinates->(jsonb_array_length(coordinates)-1)=public.ST_AsGeoJSON(entry.geometry,15)::jsonb->'coordinates'
        AND public.ST_YMin(public.Box2D(route.geometry))>=-85 AND public.ST_YMax(public.Box2D(route.geometry))<=85
        AND distance_metres>0 AND distance_metres<=100000
        AND NOT EXISTS(SELECT 1 FROM catalog.entity_characteristics c WHERE c.entity_id=route.entity_id
          AND c.key<>'APPROACH_DISTANCE' AND (c.key NOT IN('APPROACH_STEEPNESS','APPROACH_SAFETY') OR c.value_schema_version<>1
            OR c.payload NOT IN('{"stars":1}'::jsonb,'{"stars":2}'::jsonb,'{"stars":3}'::jsonb))) THEN
        native_id:=right(source.source_entity_ref,36)::uuid;
        path_id:=md5('rockdev:legacy-sector-path:'||native_id::text)::uuid;
        segment_id:=md5('rockdev:legacy-sector-segment:'||native_id::text)::uuid;
        SELECT coalesce(jsonb_agg(jsonb_build_object('key',c.key,'valueSchemaVersion',1,'value',c.payload,'geometryRevision',1,
          'status','ACTIVE','observedAt',NULL,'actorUserId',NULL,'legacyPublication',jsonb_build_object('proposalId',source.proposal_id,
            'publishedAt',to_char(source.published_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))) ORDER BY c.key),'[]'::jsonb) INTO characters
          FROM catalog.entity_characteristics c WHERE c.entity_id=route.entity_id AND c.key IN('APPROACH_STEEPNESS','APPROACH_SAFETY');
        payload:=jsonb_build_object('entityKind','ACCESS_FEATURE','featureKind','APPROACH','localRef',source.source_entity_ref,
          'targetCatalogEntityId',route.entity_id,'baseCatalogVersion',route.current_version,'visibility','MEMBERS',
          'approachId',native_id,'name',route.canonical_name,'parking',jsonb_build_object('kind','CATALOG',
            'catalogEntityId',parking.entity_id,'catalogVersion',parking.current_version),'identityRevision',1,'membershipRevision',1,
          'segments',jsonb_build_array(jsonb_build_object('segmentId',segment_id,'revision',1,
            'sections',jsonb_build_array(jsonb_build_object('mode','FREE','coordinates',coordinates)))),
          'paths',jsonb_build_array(jsonb_build_object('pathId',path_id,'entryPoint',jsonb_build_object('kind','CATALOG',
            'catalogEntityId',entry.entity_id,'catalogVersion',entry.current_version),'segmentIds',jsonb_build_array(segment_id),
            'geometryRevision',1,'notesRevision',1,'characteristicsRevision',1,'coordinates',coordinates,
            'distanceMetres',distance_metres,'notes',coalesce(route.notes,''),'characteristics',characters)),
          'owners',jsonb_build_array(jsonb_build_object('sector',jsonb_build_object('kind','CATALOG','catalogEntityId',entry.place_entity_id,
            'catalogVersion',entry.sector_version),'pathId',path_id,'membershipRevision',1,'preferenceTier',NULL,'preferenceRevision',1)),
          'provenance',route.provenance);
        UPDATE catalog.rockdev_access_features SET geometry=public.ST_Multi(geometry),shared_schema_version=4,published_change=payload,
          destination_entity_id=NULL,direction=NULL,distance_metres=NULL,estimated_minutes=NULL,notes=NULL WHERE entity_id=route.entity_id;
        INSERT INTO catalog.shared_approaches(entity_id,source_approach_id,identity_revision,membership_revision,published_change)
          VALUES(route.entity_id,native_id,1,1,payload);
        INSERT INTO catalog.shared_approach_paths(approach_entity_id,path_id,entry_entity_id,geometry_revision,notes_revision,
          characteristics_revision,geometry,distance_metres,path_payload)
          VALUES(route.entity_id,path_id,entry.entity_id,1,1,1,route.geometry,distance_metres,payload->'paths'->0);
        INSERT INTO catalog.sector_shared_approaches(approach_entity_id,sector_entity_id,path_id,membership_revision,preference_revision)
          VALUES(route.entity_id,entry.place_entity_id,path_id,1,1);
        -- Older Catalog contracts did not carry observed-at or author evidence.
        -- Keep that original evidence in the ledger; the first v5 publication
        -- supplies exact authored characteristic metadata and its immutable proof.
        INSERT INTO catalog.shared_approach_component_versions(approach_entity_id,component_kind,component_id,revision,
          payload,payload_sha256,proposal_id)
          SELECT route.entity_id,c.kind,c.id,1,c.value,catalog.canonical_json_sha256(c.value),source.proposal_id
          FROM (VALUES
            ('IDENTITY',native_id,jsonb_build_object('name',route.canonical_name,'parkingId',parking.entity_id)),
            ('MEMBERSHIP',native_id,jsonb_build_array(jsonb_build_object('sectorId',entry.place_entity_id,'pathId',path_id,'membershipRevision',1))),
            ('SEGMENT',segment_id,jsonb_build_object('sections',payload->'segments'->0->'sections')),
            ('GEOMETRY',path_id,jsonb_build_object('entryId',entry.entity_id,'segmentIds',jsonb_build_array(segment_id),
              'segments',jsonb_build_array(jsonb_build_object('segmentId',segment_id,'revision',1)),
              'coordinates',coordinates,'distanceMetres',distance_metres)),
            ('NOTES',path_id,jsonb_build_object('notes',coalesce(route.notes,'')))) c(kind,id,value);
        disposition:='CONVERTED';converted:=converted+1;
      END IF;
    END IF;
    INSERT INTO catalog.legacy_approach_migrations(entity_id,original_version,disposition,original_payload,original_sha256)
      VALUES(route.entity_id,route.current_version,disposition,original,catalog.canonical_json_sha256(original));
    IF disposition<>'CONVERTED' THEN retained:=retained+1; END IF;
  END LOOP;
  RETURN jsonb_build_object('converted',converted,'historical',retained);
END $$;
REVOKE ALL ON FUNCTION catalog.convert_historical_sector_approaches() FROM PUBLIC;
SELECT catalog.convert_historical_sector_approaches();
