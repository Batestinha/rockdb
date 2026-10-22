import {CatalogSectorAccessV5Schema,CatalogRetainedApproachV4Schema,CatalogRetainedApproachV5Schema,
  type CatalogEntityReferenceV2} from '@topomare/rockdb-contracts';
import type {DatabasePool} from './database.js';

/** Authoritative canonical paths; source references in immutable proposals are
 * resolved using publication relations, never by querying Rockdev storage. V4
 * paths are projected entry-free while their original payload remains intact. */
export async function readSectorApproachesV5(pool:DatabasePool,sectorId:string,visibilities:string[]){
  const client=await pool.connect();
  try{
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query('SET LOCAL statement_timeout=8000');
    const visible=(await client.query<{entity_id:string;current_version:number}>(`WITH RECURSIVE visible AS (
      SELECT p.entity_id,p.place_kind,e.current_version FROM catalog.places p JOIN catalog.entities e ON e.id=p.entity_id
      WHERE p.parent_entity_id IS NULL AND e.state='PUBLISHED' AND e.visibility=ANY($1::catalog.visibility[])
      UNION ALL SELECT p.entity_id,p.place_kind,e.current_version FROM catalog.places p
      JOIN catalog.entities e ON e.id=p.entity_id JOIN visible parent ON parent.entity_id=p.parent_entity_id
      WHERE e.state='PUBLISHED' AND e.visibility=ANY($1::catalog.visibility[]))
      SELECT entity_id,current_version FROM visible WHERE place_kind='SECTOR' LIMIT 100001`,[visibilities])).rows;
    if(visible.length>100000)throw Error('Canonical Sector context exceeds its bounded read.');
    if(!visible.some(p=>p.entity_id===sectorId)){await client.query('COMMIT');return undefined;}
    const visibleIds=visible.map(p=>p.entity_id);
    const metadata=(await client.query<{entity_id:string;current_version:number;byte_size:number;shared_schema_version:number}>(`
      SELECT a.entity_id,e.current_version,octet_length(a.published_change::text) byte_size,feature.shared_schema_version
      FROM catalog.shared_approaches a JOIN catalog.entities e ON e.id=a.entity_id AND e.state='PUBLISHED'
      AND e.visibility=ANY($2::catalog.visibility[]) JOIN catalog.rockdev_access_features feature ON feature.entity_id=a.entity_id
      WHERE EXISTS(SELECT 1 FROM catalog.sector_shared_approaches own WHERE own.approach_entity_id=a.entity_id
        AND own.sector_entity_id=$1 AND own.retired_at IS NULL)
      AND NOT EXISTS(SELECT 1 FROM catalog.sector_shared_approaches own WHERE own.approach_entity_id=a.entity_id
        AND own.retired_at IS NULL AND NOT(own.sector_entity_id=ANY($3::uuid[])))
      ORDER BY a.entity_id LIMIT 129`,[sectorId,visibilities,visibleIds])).rows;
    if(metadata.length>128||metadata.reduce((sum,r)=>sum+r.byte_size,0)>16*1024**2)
      throw Error('Canonical Sector approaches exceed their bounded read.');
    const rows=metadata.length?(await client.query<{entity_id:string;published_change:unknown}>(`
      SELECT entity_id,published_change FROM catalog.shared_approaches WHERE entity_id=ANY($1::uuid[]) ORDER BY entity_id`,
      [metadata.map(r=>r.entity_id)])).rows.map(r=>({...r,...metadata.find(m=>m.entity_id===r.entity_id)!})) : [];
    const output=[];
    for(const row of rows){
      const retained=row.shared_schema_version===5?CatalogRetainedApproachV5Schema.parse(row.published_change):(()=>{
        const old=CatalogRetainedApproachV4Schema.parse(row.published_change);
        return CatalogRetainedApproachV5Schema.parse({...old,paths:old.paths.map(({entryPoint:_,...path})=>path)});
      })();
      const owners=(await client.query<{sector_entity_id:string;path_id:string;membership_revision:string;
        preference_tier:string|null;preference_revision:string;preferred:boolean}>(`
        SELECT own.sector_entity_id,own.path_id,own.membership_revision::text,own.preference_tier::text,own.preference_revision::text,
          own.preference_tier IS NOT NULL AND own.preference_tier=(SELECT min(other.preference_tier)
            FROM catalog.sector_shared_approaches other JOIN catalog.entities e ON e.id=other.approach_entity_id
            WHERE other.sector_entity_id=own.sector_entity_id AND other.retired_at IS NULL AND e.state='PUBLISHED'
              AND e.visibility=ANY($2::catalog.visibility[])) preferred
        FROM catalog.sector_shared_approaches own WHERE own.approach_entity_id=$1 AND own.retired_at IS NULL
        ORDER BY own.sector_entity_id,own.path_id LIMIT 4097`,[row.entity_id,visibilities])).rows;
      const paths=(await client.query<{path_id:string}>(`SELECT path_id FROM catalog.shared_approach_paths
        WHERE approach_entity_id=$1 AND retired_at IS NULL ORDER BY path_id LIMIT 129`,[row.entity_id])).rows;
      const parkingId=(await client.query<{parking_entity_id:string}>(`SELECT parking_entity_id FROM catalog.rockdev_access_features
        WHERE entity_id=$1`,[row.entity_id])).rows[0]!.parking_entity_id;
      const parking=(await client.query<{entity_id:string;current_version:number;canonical_name:string;geometry:unknown;notes:string|null}>(`
        SELECT f.entity_id,e.current_version,f.canonical_name,ST_AsGeoJSON(f.geometry,15)::jsonb geometry,f.notes
        FROM catalog.rockdev_access_features f JOIN catalog.entities e ON e.id=f.entity_id AND e.state='PUBLISHED'
          AND e.visibility=ANY($2::catalog.visibility[]) WHERE f.entity_id=$1`,[parkingId,visibilities])).rows[0];
      if(!parking||owners.length>4096||paths.length>128||paths.length!==retained.paths.length||
        paths.some(path=>!retained.paths.some(p=>p.pathId===path.path_id))||owners.some(owner=>!paths.some(p=>p.path_id===owner.path_id)))continue;
      const ref=(entityId:string,version:number):CatalogEntityReferenceV2=>({kind:'CATALOG',catalogEntityId:entityId,catalogVersion:version});
      const approach=CatalogRetainedApproachV5Schema.parse({...retained,targetCatalogEntityId:row.entity_id,baseCatalogVersion:row.current_version,
        parking:ref(parkingId,parking.current_version),owners:owners.map(owner=>{
          const original=retained.owners.find(item=>item.pathId===owner.path_id)!;
          return {...original,sector:ref(owner.sector_entity_id,visible.find(p=>p.entity_id===owner.sector_entity_id)!.current_version),
            membershipRevision:Number(owner.membership_revision),preferenceTier:owner.preference_tier===null?null:Number(owner.preference_tier),
            preferenceRevision:Number(owner.preference_revision)};
        })});
      output.push({entityId:row.entity_id,version:row.current_version,approach,
        parking:{entityId:parking.entity_id,version:parking.current_version,name:parking.canonical_name,geometry:parking.geometry,notes:parking.notes},
        preferredPaths:owners.filter(o=>o.preferred).map(o=>({approachId:approach.approachId,sectorId:o.sector_entity_id,pathId:o.path_id}))});
    }
    const result=CatalogSectorAccessV5Schema.parse({schemaVersion:5,contract:'topomare.rockdb.sector-access.v5',sectorId,approaches:output});
    await client.query('COMMIT');return result;
  }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
}

// Every predicate is evaluated against the same complete path for this Sector.
export function sharedApproachPathFilterSql(filters:'$11',visibility:'$10'){
  return `(NOT EXISTS(SELECT 1 FROM jsonb_array_elements(${filters}::jsonb) f(value)
    WHERE f.value->>'key' IN('APPROACH_DISTANCE','APPROACH_STEEPNESS','APPROACH_SAFETY')) OR
    -- Retained v3/v4 individual approaches are filtered by their own complete
    -- characteristic set above; they do not have a shared-path row.
    (searchable.entity_kind='ACCESS_FEATURE' AND EXISTS(SELECT 1 FROM catalog.rockdev_access_features legacy
      WHERE legacy.entity_id=searchable.id AND legacy.feature_kind='APPROACH')) OR
    (searchable.entity_kind='PLACE' AND searchable.place_kind='SECTOR' AND EXISTS(
      SELECT 1 FROM catalog.sector_shared_approaches own JOIN catalog.shared_approach_paths path
        ON path.approach_entity_id=own.approach_entity_id AND path.path_id=own.path_id AND path.retired_at IS NULL
      JOIN catalog.entities approach ON approach.id=own.approach_entity_id AND approach.state='PUBLISHED'
        AND approach.visibility=ANY(${visibility}::catalog.visibility[])
      WHERE own.sector_entity_id=searchable.id AND own.retired_at IS NULL AND NOT EXISTS(
        SELECT 1 FROM catalog.sector_shared_approaches other WHERE other.approach_entity_id=own.approach_entity_id
          AND other.retired_at IS NULL AND NOT EXISTS(SELECT 1 FROM visible_place_paths visible WHERE visible.id=other.sector_entity_id))
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(${filters}::jsonb) f(value)
        WHERE f.value->>'key' IN('APPROACH_DISTANCE','APPROACH_STEEPNESS','APPROACH_SAFETY') AND NOT (
          CASE WHEN f.value->>'key'='APPROACH_DISTANCE' THEN NOT(f.value ? 'acceptedStars') OR
            (CASE WHEN path.distance_metres<=500 THEN '3' WHEN path.distance_metres<=2000 THEN '2' ELSE '1' END)
              IN(SELECT jsonb_array_elements_text(f.value->'acceptedStars'))
          ELSE EXISTS(SELECT 1 FROM jsonb_array_elements(path.path_payload->'characteristics') c(value)
            WHERE c.value->>'key'=f.value->>'key' AND c.value->>'status'='ACTIVE'
            AND (c.value->>'geometryRevision')::bigint=path.geometry_revision AND
            (NOT(f.value ? 'acceptedStars') OR c.value->'value'->>'stars' IN(SELECT jsonb_array_elements_text(f.value->'acceptedStars')))) END)
      ))))`;
}
