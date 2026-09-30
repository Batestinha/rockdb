import {CatalogSectorAccessV4Schema,CatalogSharedApproachChangeV4Schema,type CatalogEntityReferenceV2} from '@topomare/rockdb-contracts';
import type {DatabasePool} from './database.js';

/** Authoritative canonical paths; source references in immutable proposals are
 * resolved using publication relations, never by querying Rockdev storage. */
export async function readSectorApproaches(pool:DatabasePool,sectorId:string,visibilities:string[]){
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
    const metadata=(await client.query<{entity_id:string;current_version:number;byte_size:number}>(`
      SELECT a.entity_id,e.current_version,octet_length(a.published_change::text) byte_size FROM catalog.shared_approaches a
      JOIN catalog.entities e ON e.id=a.entity_id AND e.state='PUBLISHED' AND e.visibility=ANY($2::catalog.visibility[])
      WHERE EXISTS(SELECT 1 FROM catalog.sector_shared_approaches own WHERE own.approach_entity_id=a.entity_id
        AND own.sector_entity_id=$1 AND own.retired_at IS NULL)
      AND NOT EXISTS(SELECT 1 FROM catalog.sector_shared_approaches own WHERE own.approach_entity_id=a.entity_id
        AND own.retired_at IS NULL AND NOT(own.sector_entity_id=ANY($3::uuid[])))
      ORDER BY a.entity_id LIMIT 129`,[sectorId,visibilities,visibleIds])).rows;
    if(metadata.length>128||metadata.reduce((sum,r)=>sum+r.byte_size,0)>16*1024**2)
      throw Error('Canonical Sector approaches exceed their bounded read.');
    const rows=metadata.length?(await client.query<{entity_id:string;published_change:unknown}>(`
      SELECT entity_id,published_change FROM catalog.shared_approaches WHERE entity_id=ANY($1::uuid[]) ORDER BY entity_id`,
      [metadata.map(r=>r.entity_id)])).rows.map(r=>({...r,current_version:metadata.find(m=>m.entity_id===r.entity_id)!.current_version})):[];
    const output=[];
    for(const row of rows){
      const change=CatalogSharedApproachChangeV4Schema.parse(row.published_change);
      const owners=(await client.query<{sector_entity_id:string;path_id:string;membership_revision:string;
        preference_tier:string|null;preference_revision:string;preferred:boolean}>(`
        SELECT own.sector_entity_id,own.path_id,own.membership_revision::text,own.preference_tier::text,own.preference_revision::text,
          own.preference_tier IS NOT NULL AND own.preference_tier=(SELECT min(other.preference_tier)
            FROM catalog.sector_shared_approaches other JOIN catalog.entities e ON e.id=other.approach_entity_id
            WHERE other.sector_entity_id=own.sector_entity_id AND other.retired_at IS NULL AND e.state='PUBLISHED'
              AND e.visibility=ANY($2::catalog.visibility[])) preferred
        FROM catalog.sector_shared_approaches own WHERE own.approach_entity_id=$1 AND own.retired_at IS NULL
        ORDER BY own.path_id LIMIT 129`,[row.entity_id,visibilities])).rows;
      const paths=(await client.query<{path_id:string;entry_entity_id:string}>(`SELECT path_id,entry_entity_id
        FROM catalog.shared_approach_paths WHERE approach_entity_id=$1 AND retired_at IS NULL ORDER BY path_id LIMIT 129`,[row.entity_id])).rows;
      const parkingId=(await client.query<{parking_entity_id:string}>(`SELECT parking_entity_id FROM catalog.rockdev_access_features WHERE entity_id=$1`,[row.entity_id])).rows[0]!.parking_entity_id;
      const endpoints=(await client.query<{entity_id:string;current_version:number;feature_kind:string;place_entity_id:string|null;
        canonical_name:string;geometry:unknown;notes:string|null}>(`SELECT f.entity_id,e.current_version,f.feature_kind,f.place_entity_id,
        f.canonical_name,ST_AsGeoJSON(f.geometry,15)::jsonb geometry,f.notes FROM catalog.rockdev_access_features f
        JOIN catalog.entities e ON e.id=f.entity_id AND e.state='PUBLISHED' AND e.visibility=ANY($2::catalog.visibility[])
        WHERE f.entity_id=ANY($1::uuid[]) ORDER BY f.entity_id LIMIT 130`,[[parkingId,...paths.map(p=>p.entry_entity_id)],visibilities])).rows;
      if(owners.length!==change.owners.length||paths.length!==change.paths.length||owners.length>128||
        endpoints.length!==new Set([parkingId,...paths.map(p=>p.entry_entity_id)]).size)continue;
      const ref=(entityId:string,version:number):CatalogEntityReferenceV2=>({kind:'CATALOG',catalogEntityId:entityId,catalogVersion:version});
      const endpoint=(e:typeof endpoints[number])=>({entityId:e.entity_id,version:e.current_version,name:e.canonical_name,geometry:e.geometry,notes:e.notes});
      const parking=endpoints.find(e=>e.entity_id===parkingId)!;
      output.push({entityId:row.entity_id,version:row.current_version,approach:{...change,
        targetCatalogEntityId:row.entity_id,baseCatalogVersion:row.current_version,parking:ref(parkingId,parking.current_version),
        owners:change.owners.map(o=>{const own=owners.find(x=>x.path_id===o.pathId)!;
          return {...o,sector:ref(own.sector_entity_id,visible.find(p=>p.entity_id===own.sector_entity_id)!.current_version),
            membershipRevision:Number(own.membership_revision),preferenceTier:own.preference_tier===null?null:Number(own.preference_tier),preferenceRevision:Number(own.preference_revision)};}),
        paths:change.paths.map(p=>{const entry=endpoints.find(e=>e.entity_id===paths.find(x=>x.path_id===p.pathId)!.entry_entity_id)!;
          return {...p,entryPoint:ref(entry.entity_id,entry.current_version)};})},
        parking:endpoint(parking),entries:endpoints.filter(e=>e.feature_kind==='SECTOR_MARKER').map(e=>({...endpoint(e),sectorId:e.place_entity_id})),
        preferredSectorIds:owners.filter(o=>o.preferred).map(o=>o.sector_entity_id)});
    }
    const result=CatalogSectorAccessV4Schema.parse({schemaVersion:4,contract:'topomare.rockdb.sector-access.v4',sectorId,approaches:output});
    await client.query('COMMIT');return result;
  }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
}

// Every predicate is evaluated against the same complete path for this Sector.
export function sharedApproachPathFilterSql(filters:'$11',visibility:'$10'){
  return `(NOT EXISTS(SELECT 1 FROM jsonb_array_elements(${filters}::jsonb) f(value)
    WHERE f.value->>'key' IN('APPROACH_DISTANCE','APPROACH_STEEPNESS','APPROACH_SAFETY')) OR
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
