import {CatalogSectorAccessV4Schema,CatalogRetainedApproachV4Schema,type CatalogEntityReferenceV2} from '@topomare/rockdb-contracts';
import type {DatabasePool} from './database.js';

/** Compatibility reader for active v4 approaches. It never invents named
 * entries for v5 paths; upgraded records are available only from the v5
 * sector-access contract. */
export async function readSectorApproachesV4(pool:DatabasePool,sectorId:string,visibilities:string[]){
  const client=await pool.connect();
  try{
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query('SET LOCAL statement_timeout=8000');
    const visible=(await client.query<{entity_id:string;current_version:number}>(`WITH RECURSIVE visible AS (
      SELECT p.entity_id,p.place_kind,e.current_version FROM catalog.places p JOIN catalog.entities e ON e.id=p.entity_id
      WHERE p.parent_entity_id IS NULL AND e.state='PUBLISHED' AND e.visibility=ANY($1::catalog.visibility[])
      UNION ALL SELECT p.entity_id,p.place_kind,e.current_version FROM catalog.places p JOIN catalog.entities e ON e.id=p.entity_id
      JOIN visible parent ON parent.entity_id=p.parent_entity_id WHERE e.state='PUBLISHED' AND e.visibility=ANY($1::catalog.visibility[]))
      SELECT entity_id,current_version FROM visible WHERE place_kind='SECTOR' LIMIT 100001`,[visibilities])).rows;
    if(visible.length>100000)throw Error('Canonical Sector context exceeds its bounded read.');
    if(!visible.some(p=>p.entity_id===sectorId)){await client.query('COMMIT');return undefined;}
    const metadata=(await client.query<{entity_id:string;current_version:number;byte_size:number}>(`
      SELECT a.entity_id,e.current_version,octet_length(a.published_change::text) byte_size FROM catalog.shared_approaches a
      JOIN catalog.entities e ON e.id=a.entity_id AND e.state='PUBLISHED' AND e.visibility=ANY($2::catalog.visibility[])
      JOIN catalog.rockdev_access_features feature ON feature.entity_id=a.entity_id AND feature.shared_schema_version=4
      WHERE EXISTS(SELECT 1 FROM catalog.sector_shared_approaches own WHERE own.approach_entity_id=a.entity_id
        AND own.sector_entity_id=$1 AND own.retired_at IS NULL)
      AND NOT EXISTS(SELECT 1 FROM catalog.sector_shared_approaches own WHERE own.approach_entity_id=a.entity_id
        AND own.retired_at IS NULL AND NOT(own.sector_entity_id=ANY($3::uuid[]))) ORDER BY a.entity_id LIMIT 129`,
      [sectorId,visibilities,visible.map(p=>p.entity_id)])).rows;
    if(metadata.length>128||metadata.reduce((sum,r)=>sum+r.byte_size,0)>16*1024**2)throw Error('Canonical Sector approaches exceed their bounded read.');
    const changes=metadata.length?(await client.query<{entity_id:string;published_change:unknown}>(`
      SELECT entity_id,published_change FROM catalog.shared_approaches WHERE entity_id=ANY($1::uuid[]) ORDER BY entity_id`,
      [metadata.map(r=>r.entity_id)])).rows:[];
    const output=[];
    for(const row of changes){
      const change=CatalogRetainedApproachV4Schema.parse(row.published_change),meta=metadata.find(m=>m.entity_id===row.entity_id)!;
      const owners=(await client.query<{sector_entity_id:string;path_id:string;membership_revision:string;preference_tier:string|null;
        preference_revision:string;preferred:boolean}>(`SELECT own.sector_entity_id,own.path_id,own.membership_revision::text,
          own.preference_tier::text,own.preference_revision::text,own.preference_tier IS NOT NULL AND own.preference_tier=(
            SELECT min(other.preference_tier) FROM catalog.sector_shared_approaches other JOIN catalog.entities e ON e.id=other.approach_entity_id
            WHERE other.sector_entity_id=own.sector_entity_id AND other.retired_at IS NULL AND e.state='PUBLISHED'
              AND e.visibility=ANY($2::catalog.visibility[])) preferred FROM catalog.sector_shared_approaches own
          WHERE own.approach_entity_id=$1 AND own.retired_at IS NULL ORDER BY own.path_id LIMIT 129`,[row.entity_id,visibilities])).rows;
      const paths=(await client.query<{path_id:string;entry_entity_id:string}>(`SELECT path_id,entry_entity_id FROM catalog.shared_approach_paths
        WHERE approach_entity_id=$1 AND retired_at IS NULL AND entry_entity_id IS NOT NULL ORDER BY path_id LIMIT 129`,[row.entity_id])).rows;
      const parkingId=(await client.query<{parking_entity_id:string}>(
        `SELECT parking_entity_id FROM catalog.rockdev_access_features WHERE entity_id=$1`,[row.entity_id])).rows[0]!.parking_entity_id;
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
      output.push({entityId:row.entity_id,version:meta.current_version,approach:{...change,targetCatalogEntityId:row.entity_id,
        baseCatalogVersion:meta.current_version,parking:ref(parkingId,parking.current_version),owners:change.owners.map(owner=>{
          const own=owners.find(item=>item.path_id===owner.pathId)!;return {...owner,
            sector:ref(own.sector_entity_id,visible.find(p=>p.entity_id===own.sector_entity_id)!.current_version),
            membershipRevision:Number(own.membership_revision),preferenceTier:own.preference_tier===null?null:Number(own.preference_tier),
            preferenceRevision:Number(own.preference_revision)};}),paths:change.paths.map(path=>{const entry=endpoints.find(endpoint=>
              endpoint.entity_id===paths.find(item=>item.path_id===path.pathId)!.entry_entity_id)!;
            return {...path,entryPoint:ref(entry.entity_id,entry.current_version)};})},parking:endpoint(parking),
        entries:endpoints.filter(e=>e.feature_kind==='SECTOR_MARKER').map(e=>({...endpoint(e),sectorId:e.place_entity_id})),
        preferredSectorIds:owners.filter(owner=>owner.preferred).map(owner=>owner.sector_entity_id)});
    }
    const result=CatalogSectorAccessV4Schema.parse({schemaVersion:4,contract:'topomare.rockdb.sector-access.v4',sectorId,approaches:output});
    await client.query('COMMIT');return result;
  }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
}
