import {randomUUID} from 'node:crypto';
import type {RockSuiteClimbDelivery} from '@topomare/rockexplorer/climbing/climb-delivery';
import type {ClimbingKind,RecordFields} from '@topomare/rockexplorer/climbing/model';
function emptySourceFields(kind:ClimbingKind,name:string):RecordFields{
 return {kind,name,description:'',parentId:null,visibility:'PUBLIC',stage:'DEVELOPMENT_STARTED',generated:false,
  spatial:{point:null,footprint:null,horizontalUncertaintyMetres:null,precision:'UNKNOWN',evidenceIds:[]},
  sources:[],characteristics:[],media:[],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null};
}
export function completeDelivery():RockSuiteClimbDelivery{
 const sourceId=randomUUID(),sourceDocumentId=randomUUID(),sha='a'.repeat(64);
 const records=([['region','REGION',null],['area','AREA','region'],['sector','SECTOR','area'],['rock','BOULDER','sector'],['climb','PROBLEM','sector']] as const)
  .map(([id,kind,parent])=>({id,revision:1,aliases:[id],replaces:[],evidenceIds:[randomUUID()],fields:{...emptySourceFields(kind,id),parentId:parent,sources:[{sourceId,subjectId:randomUUID()}]}}));
 const climb=records.at(-1)!;
 climb.fields.spatial={point:{type:'Point',coordinates:[-9.5,38.8]},footprint:null,precision:'APPROXIMATE',horizontalUncertaintyMetres:30,evidenceIds:climb.evidenceIds};
 climb.fields.media=[{id:'photo',assetId:'photo',kind:'PHOTO',provider:'CATALOG',status:'READY',sha256:sha,revision:1,byteSize:100,mimeType:'image/jpeg',problemIds:[]}];
 climb.fields.climb={schemaVersion:1,sectorId:'sector',areaId:'area',regionId:'region',rockId:'rock',routeId:null,omissions:[],drawings:[{photoId:'photo',photoSha256:sha,points:[{x:.1,y:.8},{x:.7,y:.1}]}]};
 return {schemaVersion:1,contract:'rocksuite.climb-delivery.v1',idempotencyKey:randomUUID(),sourceId,sourceDocumentId,sourceSha256:sha,
  climbId:'climb',revision:1,revisionId:randomUUID(),previousRevisionId:null,operation:'UPSERT',records,
  assembly:{id:randomUUID(),recipe:'synthetic',dependencySha256:sha,completedAt:new Date().toISOString(),assessmentIds:[]},
  approvals:[{requestId:randomUUID(),authorizationId:randomUUID(),payloadSha256:sha,actorId:randomUUID(),kind:'HUMAN'}],sources:[{sourceDocumentId,sha256:sha}],releaseContextIds:[],retireLegacyContext:[]};
}
