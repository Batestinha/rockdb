import {createHash} from 'node:crypto';
import {canonicalJson,type CatalogSharedApproachChangeV4,type CatalogSharedApproachChangeV5,
  type CatalogEntityReferenceV2} from '@topomare/rockdb-contracts';
import type {PoolClient} from 'pg';

export class SharedApproachPublicationError extends Error{
  constructor(readonly code:string,message:string){super(message);}
}
type Resolver=(reference:CatalogEntityReferenceV2,kind:'SECTOR'|'PARKING'|'SECTOR_MARKER')=>Promise<string>;
type Change=CatalogSharedApproachChangeV4|CatalogSharedApproachChangeV5;
type Owner=Change['owners'][number];
type Path=Change['paths'][number];

function associationComponentId(sectorId:string,pathId:string){
  const hex=createHash('sha256').update(`topomare.preference.v5\0${sectorId.toLowerCase()}\0${pathId.toLowerCase()}`).digest('hex').slice(0,32).split('');
  hex[12]='5';hex[16]=((parseInt(hex[16]!,16)&3)|8).toString(16);
  const value=hex.join('');return `${value.slice(0,8)}-${value.slice(8,12)}-${value.slice(12,16)}-${value.slice(16,20)}-${value.slice(20)}`;
}

export async function publishSharedApproach(client:PoolClient,proposalId:string,entityId:string,version:number,
  change:Change,resolve:Resolver):Promise<Record<string,string>>{
  const representationVersion='entryPoint' in change.paths[0]!?4:5;
  const parkingId=await resolve(change.parking,'PARKING'),resolved:Record<string,string>={parkingEntityId:parkingId};
  const parking=(await client.query<{coordinates:[number,number]}>(
    `SELECT (ST_AsGeoJSON(geometry,15)::jsonb)->'coordinates' coordinates FROM catalog.rockdev_access_features WHERE entity_id=$1`,[parkingId])).rows[0]!;
  const owners:{owner:Owner;path:Path;sectorId:string}[]=[];
  const entries=new Map<string,string>();
  for(const owner of change.owners){
    const sectorId=await resolve(owner.sector,'SECTOR'),path=change.paths.find(p=>p.pathId===owner.pathId)!;
    if(owners.some(o=>o.sectorId===sectorId&&o.path.pathId===path.pathId))
      throw new SharedApproachPublicationError('duplicate_owner','Each Sector/path association must be unique');
    const first=path.coordinates[0]!;
    if(!change.retirement&&(first[0]!==parking.coordinates[0]||first[1]!==parking.coordinates[1]))
      throw new SharedApproachPublicationError('invalid_endpoint','Every complete path must start at the selected parking coordinate');
    if(representationVersion===4){
      const oldPath=path as CatalogSharedApproachChangeV4['paths'][number];
      let entryId=entries.get(path.pathId);
      if(!entryId){entryId=await resolve(oldPath.entryPoint,'SECTOR_MARKER');entries.set(path.pathId,entryId);}
      const entry=(await client.query<{place_entity_id:string;coordinates:[number,number]}>(
        `SELECT place_entity_id,(ST_AsGeoJSON(geometry,15)::jsonb)->'coordinates' coordinates
          FROM catalog.rockdev_access_features WHERE entity_id=$1`,[entryId])).rows[0]!;
      const last=path.coordinates.at(-1)!;
      if(entry.place_entity_id!==sectorId||!change.retirement&&(last[0]!==entry.coordinates[0]||last[1]!==entry.coordinates[1]))
        throw new SharedApproachPublicationError('invalid_endpoint','V4 paths must retain their owning Sector entry coordinate');
      resolved[`entry:${path.pathId}`]=entryId;
    }
    owners.push({owner,path,sectorId});
    resolved[representationVersion===4?`sector:${path.pathId}`:`sector:${sectorId}:${path.pathId}`]=sectorId;
  }
  if(version>1){
    const old=(await client.query<{feature_kind:string;source_approach_id:string|null;shared_schema_version:number|null}>(`SELECT feature.feature_kind,shared.source_approach_id,feature.shared_schema_version
      FROM catalog.rockdev_access_features feature LEFT JOIN catalog.shared_approaches shared ON shared.entity_id=feature.entity_id
      WHERE feature.entity_id=$1 FOR UPDATE OF feature`,[entityId])).rows[0];
    if(old?.feature_kind!=='APPROACH'||old.source_approach_id&&old.source_approach_id!==change.approachId)
      throw new SharedApproachPublicationError('target_not_publishable','A shared approach identity cannot be replaced');
    if(old.shared_schema_version===5&&representationVersion<5)
      throw new SharedApproachPublicationError('proposal_contract_upgrade_required','Entry-free shared access cannot be overwritten by the legacy entry-point contract');
  }
  const geometry={type:'MultiLineString',coordinates:change.paths.map(p=>p.coordinates)};
  const values=[entityId,change.name,canonicalJson(geometry),parkingId,canonicalJson(change.provenance),canonicalJson(change),representationVersion];
  const saved=await client.query(version===1?`INSERT INTO catalog.rockdev_access_features
    (entity_id,feature_kind,canonical_name,geometry,parking_entity_id,provenance,published_change,shared_schema_version)
    VALUES($1,'APPROACH',$2,ST_SetSRID(ST_GeomFromGeoJSON($3::jsonb),4326),$4,$5::jsonb,$6::jsonb,$7)`:
    `UPDATE catalog.rockdev_access_features SET canonical_name=$2,geometry=ST_SetSRID(ST_GeomFromGeoJSON($3::jsonb),4326),
      parking_entity_id=$4,provenance=$5::jsonb,published_change=$6::jsonb,shared_schema_version=$7,
      place_entity_id=NULL,destination_entity_id=NULL,direction=NULL,distance_metres=NULL,estimated_minutes=NULL,capacity=NULL,notes=NULL WHERE entity_id=$1`,values);
  if(saved.rowCount!==1)throw new SharedApproachPublicationError('catalog_shape_missing','Approach shape is missing');
  await client.query(`INSERT INTO catalog.shared_approaches(entity_id,source_approach_id,identity_revision,membership_revision,published_change)
    VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT(entity_id) DO UPDATE SET identity_revision=$3,membership_revision=$4,published_change=$5::jsonb`,
    [entityId,change.approachId,change.identityRevision,change.membershipRevision,canonicalJson(change)]);
  const record=async(kind:string,id:string,revision:number,payload:unknown)=>{
    const bytes=canonicalJson(payload),sha=createHash('sha256').update(bytes).digest('hex');
    const latest=(await client.query<{revision:string}>(`SELECT revision::text FROM catalog.shared_approach_component_versions
      WHERE approach_entity_id=$1 AND component_kind=$2 AND component_id=$3 AND representation_version=$4 ORDER BY revision DESC LIMIT 1`,
      [entityId,kind,id,representationVersion])).rows[0];
    if(latest&&Number(latest.revision)>revision)throw new SharedApproachPublicationError('component_revision_conflict','An approach component revision cannot move backwards');
    const row=(await client.query<{payload_sha256:string}>(`INSERT INTO catalog.shared_approach_component_versions
      (approach_entity_id,component_kind,component_id,representation_version,revision,payload,payload_sha256,proposal_id)
      VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8) ON CONFLICT DO NOTHING RETURNING payload_sha256`,
      [entityId,kind,id,representationVersion,revision,bytes,sha,proposalId])).rows[0];
    const existing=row??(await client.query<{payload_sha256:string}>(`SELECT payload_sha256 FROM catalog.shared_approach_component_versions
      WHERE approach_entity_id=$1 AND component_kind=$2 AND component_id=$3 AND representation_version=$4 AND revision=$5`,
      [entityId,kind,id,representationVersion,revision])).rows[0];
    if(existing?.payload_sha256!==sha)throw new SharedApproachPublicationError('component_revision_conflict','An immutable approach component revision was reused with different values');
  };
  await record('IDENTITY',change.approachId,change.identityRevision,{name:change.name,parkingId});
  await record('MEMBERSHIP',change.approachId,change.membershipRevision,owners.map(o=>({sectorId:o.sectorId,pathId:o.path.pathId,
    membershipRevision:o.owner.membershipRevision})).sort((a,b)=>`${a.sectorId}:${a.pathId}`.localeCompare(`${b.sectorId}:${b.pathId}`)));
  for(const segment of change.segments)await record('SEGMENT',segment.segmentId,segment.revision,{sections:segment.sections});
  const incomingOwners=canonicalJson(owners.map(o=>({sector_id:o.sectorId,path_id:o.path.pathId})));
  await client.query(`UPDATE catalog.sector_shared_approaches existing SET retired_at=clock_timestamp()
    WHERE existing.approach_entity_id=$1 AND existing.retired_at IS NULL AND NOT EXISTS(
      SELECT 1 FROM jsonb_to_recordset($2::jsonb) incoming(sector_id uuid,path_id uuid)
      WHERE incoming.sector_id=existing.sector_entity_id AND incoming.path_id=existing.path_id)`,[entityId,incomingOwners]);
  await client.query(`UPDATE catalog.shared_approach_paths SET retired_at=clock_timestamp()
    WHERE approach_entity_id=$1 AND NOT(path_id=ANY($2::uuid[])) AND retired_at IS NULL`,[entityId,change.paths.map(p=>p.pathId)]);
  for(const path of change.paths){
    const entryId=representationVersion===4?entries.get(path.pathId)!:null;
    await record('GEOMETRY',path.pathId,path.geometryRevision,{...(entryId?{entryId}:{}),segmentIds:path.segmentIds,
      segments:path.segmentIds.map(id=>({segmentId:id,revision:change.segments.find(s=>s.segmentId===id)!.revision})),coordinates:path.coordinates,distanceMetres:path.distanceMetres});
    await record('NOTES',path.pathId,path.notesRevision,{notes:path.notes});
    await record('CHARACTERISTICS',path.pathId,path.characteristicsRevision,path.characteristics.map(({status:_,...c})=>c));
    await client.query(`INSERT INTO catalog.shared_approach_paths(approach_entity_id,path_id,entry_entity_id,geometry_revision,
      notes_revision,characteristics_revision,geometry,distance_metres,path_payload)
      VALUES($1,$2,$3,$4,$5,$6,ST_SetSRID(ST_GeomFromGeoJSON($7::jsonb),4326),$8,$9::jsonb)
      ON CONFLICT(approach_entity_id,path_id) DO UPDATE SET entry_entity_id=$3,geometry_revision=$4,notes_revision=$5,
        characteristics_revision=$6,geometry=ST_SetSRID(ST_GeomFromGeoJSON($7::jsonb),4326),distance_metres=$8,path_payload=$9::jsonb,retired_at=NULL`,
      [entityId,path.pathId,entryId,path.geometryRevision,path.notesRevision,path.characteristicsRevision,
        canonicalJson({type:'LineString',coordinates:path.coordinates}),path.distanceMetres,canonicalJson(path)]);
  }
  for(const {owner,path,sectorId} of owners){
    await record('PREFERENCE',representationVersion===4?sectorId:associationComponentId(sectorId,path.pathId),owner.preferenceRevision,
      {sectorId,pathId:path.pathId,tier:owner.preferenceTier});
    await client.query(`INSERT INTO catalog.sector_shared_approaches(approach_entity_id,sector_entity_id,path_id,membership_revision,preference_tier,preference_revision)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(approach_entity_id,sector_entity_id,path_id) DO UPDATE SET membership_revision=$4,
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
