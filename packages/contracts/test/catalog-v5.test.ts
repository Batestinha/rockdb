import {describe,expect,it} from 'vitest';
import {CatalogProposalEnvelopeV4Schema,CatalogProposalEnvelopeV5Schema,CatalogSharedApproachChangeV4Schema,
  CHARACTERISTIC_REGISTRY_CONTRACT,CHARACTERISTIC_REGISTRY_SHA256,CHARACTERISTIC_REGISTRY_VERSION,
  approachLength} from '../src/index.js';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const ref=(localRef:string)=>({kind:'SOURCE' as const,localRef});
const parking=[-9,38] as [number,number],fork=[-8.999,38] as [number,number];
const arrivalA=[-8.998,38.001] as [number,number],arrivalB=[-8.998,37.999] as [number,number];
const provenance={source:'MANUAL' as const};
const approach=()=>({entityKind:'ACCESS_FEATURE',featureKind:'APPROACH',localRef:'approach',visibility:'MEMBERS',
  approachId:id(1),name:'Shared walking path',parking:ref('parking'),identityRevision:1,membershipRevision:2,
  segments:[{segmentId:id(10),revision:1,sections:[{mode:'FREE',coordinates:[parking,fork]}]},
    {segmentId:id(11),revision:2,sections:[{mode:'FREE',coordinates:[fork,arrivalA]}]},
    {segmentId:id(12),revision:1,sections:[{mode:'FREE',coordinates:[fork,arrivalB]}]}],
  paths:[{pathId:id(20),entryPoint:ref('entry-a'),segmentIds:[id(10),id(11)],geometryRevision:2,notesRevision:3,
    characteristicsRevision:4,coordinates:[parking,fork,arrivalA],distanceMetres:approachLength([parking,fork,arrivalA]),notes:'Wet steps',
    characteristics:[{key:'APPROACH_SAFETY',valueSchemaVersion:1,value:{stars:2},geometryRevision:1,status:'NEEDS_REVIEW',
      observedAt:'2026-09-30T00:00:00Z',actorUserId:id(2)}]},
    {pathId:id(21),entryPoint:ref('entry-b'),segmentIds:[id(10),id(12)],geometryRevision:1,notesRevision:1,
      characteristicsRevision:1,coordinates:[parking,fork,arrivalB],distanceMetres:approachLength([parking,fork,arrivalB]),notes:'',characteristics:[]}],
  owners:[{sector:ref('sector-a'),pathId:id(20),membershipRevision:2,preferenceTier:2,preferenceRevision:5},
    {sector:ref('sector-b'),pathId:id(21),membershipRevision:1,preferenceTier:null,preferenceRevision:3}],provenance});
const envelope=()=>({schemaVersion:5,contract:'topomare.rockdb.catalog-proposal.v5',sourceSystem:'ROCKDEV',
  characteristicRegistry:{contract:CHARACTERISTIC_REGISTRY_CONTRACT,version:CHARACTERISTIC_REGISTRY_VERSION,sha256:CHARACTERISTIC_REGISTRY_SHA256},
  sourceRecordId:'fixture',sourceVersion:'1',idempotencyKey:'fixture:1',submittedByUserId:id(2),
  changes:[...['sector-a','sector-b'].map(localRef=>({entityKind:'PLACE',placeKind:'SECTOR',localRef,visibility:'MEMBERS',name:localRef,aliases:[],characteristics:[]})),
    {entityKind:'ACCESS_FEATURE',featureKind:'PARKING',localRef:'parking',visibility:'MEMBERS',name:'Parking',servedPlaces:[ref('sector-a'),ref('sector-b')],geometry:{type:'Point',coordinates:parking},provenance,characteristics:[]},
    ...[['entry-a','sector-a',arrivalA],['entry-b','sector-b',arrivalB]].map(([localRef,sector,coordinates])=>({entityKind:'ACCESS_FEATURE',featureKind:'SECTOR_MARKER',
      localRef,visibility:'MEMBERS',name:localRef,place:ref(sector as string),geometry:{type:'Point',coordinates},provenance,characteristics:[]})),approach()],
  provenance:[{kind:'FIELD_OBSERVATION',reference:'fixture',observedAt:'2026-09-30T00:00:00Z'}]});

describe('Catalog proposal v5 and shared access v4',()=>{
  it('retains one identity, shared trunks, independent component revisions and sector ranks',()=>{
    const parsed=CatalogProposalEnvelopeV5Schema.parse(envelope());
    const shared=parsed.changes.find(c=>'paths' in c)!;
    expect('paths' in shared&&shared.paths[0]!.segmentIds[0]).toBe(id(10));
    expect('paths' in shared&&shared.paths[1]!.segmentIds[0]).toBe(id(10));
    expect('owners' in shared&&shared.owners.map(o=>o.preferenceTier)).toEqual([2,null]);
    expect('paths' in shared&&shared.paths[0]!.characteristics[0]!.status).toBe('NEEDS_REVIEW');
  });
  it('rejects unresolved owners, boulder owners and missing path branches',()=>{
    const value=envelope();value.changes=value.changes.filter(c=>c.localRef!=='sector-b');
    expect(CatalogProposalEnvelopeV5Schema.safeParse(value).success).toBe(false);
    const boulder=envelope();Object.assign(boulder.changes.find(c=>c.localRef==='sector-a')!,{placeKind:'BOULDER'});
    expect(CatalogProposalEnvelopeV5Schema.safeParse(boulder).success).toBe(false);
    const broken=approach();broken.paths[0]!.segmentIds=[id(12)];
    expect(CatalogSharedApproachChangeV4Schema.safeParse(broken).success).toBe(false);
  });
  it('rejects stale active characteristics, disconnected sections and incorrect derived distance',()=>{
    const stale=approach();stale.paths[0]!.characteristics[0]!.status='ACTIVE';
    expect(CatalogSharedApproachChangeV4Schema.safeParse(stale).success).toBe(false);
    const disconnected=approach();disconnected.segments[1]!.sections[0]!.coordinates[0]=arrivalB;
    expect(CatalogSharedApproachChangeV4Schema.safeParse(disconnected).success).toBe(false);
    const distance=approach();distance.paths[0]!.distanceMetres+=1;
    expect(CatalogSharedApproachChangeV4Schema.safeParse(distance).success).toBe(false);
  });
  it('keeps old strict proposal contracts unchanged',()=>{
    const legacy=envelope();Object.assign(legacy,{schemaVersion:4,contract:'topomare.rockdb.catalog-proposal.v4'});
    expect(CatalogProposalEnvelopeV4Schema.safeParse(legacy).success).toBe(false);
  });
});
