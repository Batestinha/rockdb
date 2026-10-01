import {createHash} from 'node:crypto';
import {canonicalJson,type CatalogSharedApproachChangeV4,type CatalogEntityReferenceV2} from '@topomare/rockdb-contracts';
import type {PoolClient} from 'pg';

export class SharedApproachPublicationError extends Error{
  constructor(readonly code:string,message:string){super(message);}
}
type Resolver=(reference:CatalogEntityReferenceV2,kind:'SECTOR'|'PARKING'|'SECTOR_MARKER')=>Promise<string>;

export async function publishSharedApproach(client:PoolClient,proposalId:string,entityId:string,version:number,
  change:CatalogSharedApproachChangeV4,resolve:Resolver):Promise<Record<string,string>>{
  const parkingId=await resolve(change.parking,'PARKING'),resolved:Record<string,string>={parkingEntityId:parkingId};
  const parking=(await client.query<{coordinates:[number,number]}>(
    `SELECT (ST_AsGeoJSON(geometry,15)::jsonb)->'coordinates' coordinates FROM catalog.rockdev_access_features WHERE entity_id=$1`,[parkingId])).rows[0]!;
  const owners:{owner:CatalogSharedApproachChangeV4['owners'][number];path:CatalogSharedApproachChangeV4['paths'][number];sectorId:string;entryId:string}[]=[];
  for(const owner of change.owners){
    const sectorId=await resolve(owner.sector,'SECTOR'),path=change.paths.find(p=>p.pathId===owner.pathId)!;
    if(owners.some(o=>o.sectorId===sectorId))throw new SharedApproachPublicationError('duplicate_owner','Each Sector owns one complete path in this approach');
    const entryId=await resolve(path.entryPoint,'SECTOR_MARKER');
    const entry=(await client.query<{place_entity_id:string;coordinates:[number,number]}>(
      `SELECT place_entity_id,(ST_AsGeoJSON(geometry,15)::jsonb)->'coordinates' coordinates
        FROM catalog.rockdev_access_features WHERE entity_id=$1`,[entryId])).rows[0]!;
    const first=path.coordinates[0]!,last=path.coordinates.at(-1)!;
    if(entry.place_entity_id!==sectorId||!change.retirement&&(first[0]!==parking.coordinates[0]||first[1]!==parking.coordinates[1]||
      last[0]!==entry.coordinates[0]||last[1]!==entry.coordinates[1]))
      throw new SharedApproachPublicationError('invalid_endpoint','Every complete path must retain exact parking and owning Sector entry coordinates');
    owners.push({owner,path,sectorId,entryId});resolved[`sector:${owner.pathId}`]=sectorId;resolved[`entry:${owner.pathId}`]=entryId;
  }
  if(version>1){
    const old=(await client.query<{feature_kind:string;source_approach_id:string|null}>(`SELECT feature.feature_kind,shared.source_approach_id
      FROM catalog.rockdev_access_features feature LEFT JOIN catalog.shared_approaches shared ON shared.entity_id=feature.entity_id
      WHERE feature.entity_id=$1 FOR UPDATE OF feature`,[entityId])).rows[0];
    if(old?.feature_kind!=='APPROACH'||old.source_approach_id&&old.source_approach_id!==change.approachId)
      throw new SharedApproachPublicationError('target_not_publishable','A shared approach identity cannot be replaced');
  }
  const geometry={type:'MultiLineString',coordinates:change.paths.map(p=>p.coordinates)};
  const values=[entityId,change.name,canonicalJson(geometry),parkingId,canonicalJson(change.provenance),canonicalJson(change)];
  const saved=await client.query(version===1?`INSERT INTO catalog.rockdev_access_features
    (entity_id,feature_kind,canonical_name,geometry,parking_entity_id,provenance,published_change,shared_schema_version)
    VALUES($1,'APPROACH',$2,ST_SetSRID(ST_GeomFromGeoJSON($3::jsonb),4326),$4,$5::jsonb,$6::jsonb,4)`:
    `UPDATE catalog.rockdev_access_features SET canonical_name=$2,geometry=ST_SetSRID(ST_GeomFromGeoJSON($3::jsonb),4326),
      parking_entity_id=$4,provenance=$5::jsonb,published_change=$6::jsonb,shared_schema_version=4,
      place_entity_id=NULL,destination_entity_id=NULL,direction=NULL,distance_metres=NULL,estimated_minutes=NULL,capacity=NULL,notes=NULL WHERE entity_id=$1`,values);
  if(saved.rowCount!==1)throw new SharedApproachPublicationError('catalog_shape_missing','Approach shape is missing');
  await client.query(`INSERT INTO catalog.shared_approaches(entity_id,source_approach_id,identity_revision,membership_revision,published_change)
    VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT(entity_id) DO UPDATE SET identity_revision=$3,membership_revision=$4,published_change=$5::jsonb`,
    [entityId,change.approachId,change.identityRevision,change.membershipRevision,canonicalJson(change)]);
  const record=async(kind:string,id:string,revision:number,payload:unknown)=>{
    const bytes=canonicalJson(payload),sha=createHash('sha256').update(bytes).digest('hex');
    const latest=(await client.query<{revision:string}>(`SELECT revision::text FROM catalog.shared_approach_component_versions
      WHERE approach_entity_id=$1 AND component_kind=$2 AND component_id=$3 ORDER BY revision DESC LIMIT 1`,[entityId,kind,id])).rows[0];
    if(latest&&Number(latest.revision)>revision)throw new SharedApproachPublicationError('component_revision_conflict','An approach component revision cannot move backwards');
    const row=(await client.query<{payload_sha256:string}>(`INSERT INTO catalog.shared_approach_component_versions
      (approach_entity_id,component_kind,component_id,revision,payload,payload_sha256,proposal_id)
      VALUES($1,$2,$3,$4,$5::jsonb,$6,$7) ON CONFLICT DO NOTHING RETURNING payload_sha256`,[entityId,kind,id,revision,bytes,sha,proposalId])).rows[0];
    const existing=row??(await client.query<{payload_sha256:string}>(`SELECT payload_sha256 FROM catalog.shared_approach_component_versions
      WHERE approach_entity_id=$1 AND component_kind=$2 AND component_id=$3 AND revision=$4`,[entityId,kind,id,revision])).rows[0];
    if(existing?.payload_sha256!==sha)throw new SharedApproachPublicationError('component_revision_conflict','An immutable approach component revision was reused with different values');
  };
  await record('IDENTITY',change.approachId,change.identityRevision,{name:change.name,parkingId});
  await record('MEMBERSHIP',change.approachId,change.membershipRevision,owners.map(o=>({sectorId:o.sectorId,pathId:o.path.pathId,membershipRevision:o.owner.membershipRevision})).sort((a,b)=>a.sectorId.localeCompare(b.sectorId)));
  for(const segment of change.segments)await record('SEGMENT',segment.segmentId,segment.revision,{sections:segment.sections});
  await client.query(`UPDATE catalog.sector_shared_approaches SET retired_at=clock_timestamp()
    WHERE approach_entity_id=$1 AND NOT(sector_entity_id=ANY($2::uuid[])) AND retired_at IS NULL`,[entityId,owners.map(o=>o.sectorId)]);
  await client.query(`UPDATE catalog.shared_approach_paths SET retired_at=clock_timestamp()
    WHERE approach_entity_id=$1 AND NOT(path_id=ANY($2::uuid[])) AND retired_at IS NULL`,[entityId,change.paths.map(p=>p.pathId)]);
  for(const {owner,path,sectorId,entryId} of owners){
    await record('GEOMETRY',path.pathId,path.geometryRevision,{entryId,segmentIds:path.segmentIds,
      segments:path.segmentIds.map(id=>({segmentId:id,revision:change.segments.find(s=>s.segmentId===id)!.revision})),coordinates:path.coordinates,distanceMetres:path.distanceMetres});
    await record('NOTES',path.pathId,path.notesRevision,{notes:path.notes});
    // Review status is derived from the current geometry. It is not an authored
    // characteristic edit, so exclude it from the independent version digest.
    await record('CHARACTERISTICS',path.pathId,path.characteristicsRevision,path.characteristics.map(({status:_,...c})=>c));
    await record('PREFERENCE',sectorId,owner.preferenceRevision,{tier:owner.preferenceTier});
    await client.query(`INSERT INTO catalog.shared_approach_paths(approach_entity_id,path_id,entry_entity_id,geometry_revision,
      notes_revision,characteristics_revision,geometry,distance_metres,path_payload)
      VALUES($1,$2,$3,$4,$5,$6,ST_SetSRID(ST_GeomFromGeoJSON($7::jsonb),4326),$8,$9::jsonb)
      ON CONFLICT(approach_entity_id,path_id) DO UPDATE SET entry_entity_id=$3,geometry_revision=$4,notes_revision=$5,
        characteristics_revision=$6,geometry=ST_SetSRID(ST_GeomFromGeoJSON($7::jsonb),4326),distance_metres=$8,path_payload=$9::jsonb,retired_at=NULL`,
      [entityId,path.pathId,entryId,path.geometryRevision,path.notesRevision,path.characteristicsRevision,canonicalJson({type:'LineString',coordinates:path.coordinates}),path.distanceMetres,canonicalJson(path)]);
    await client.query(`INSERT INTO catalog.sector_shared_approaches(approach_entity_id,sector_entity_id,path_id,membership_revision,preference_tier,preference_revision)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(approach_entity_id,sector_entity_id) DO UPDATE SET path_id=$3,membership_revision=$4,
        preference_tier=$5,preference_revision=$6,retired_at=NULL`,[entityId,sectorId,path.pathId,owner.membershipRevision,owner.preferenceTier,owner.preferenceRevision]);
  }
  if(change.retirement){
    await client.query(`INSERT INTO catalog.shared_approach_retirements
      (approach_entity_id,proposal_id,catalog_version,retired_at,reason) VALUES($1,$2,$3,$4,$5)`,
      [entityId,proposalId,version,change.retirement.retiredAt,change.retirement.reason]);
    await client.query(`UPDATE catalog.entities SET state='RETIRED' WHERE id=$1`,[entityId]);
    await client.query(`UPDATE catalog.sector_shared_approaches SET retired_at=$2
      WHERE approach_entity_id=$1 AND retired_at IS NULL`,[entityId,change.retirement.retiredAt]);
    await client.query(`UPDATE catalog.shared_approach_paths SET retired_at=$2
      WHERE approach_entity_id=$1 AND retired_at IS NULL`,[entityId,change.retirement.retiredAt]);
  }
  return resolved;
}
