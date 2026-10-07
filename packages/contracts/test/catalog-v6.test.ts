import {describe,expect,it} from 'vitest';
import {CatalogProposalEnvelopeV5Schema,CatalogProposalEnvelopeV6Schema,CatalogSharedApproachChangeV5Schema,
  CHARACTERISTIC_REGISTRY_CONTRACT,CHARACTERISTIC_REGISTRY_SHA256,CHARACTERISTIC_REGISTRY_VERSION,approachLength} from '../src/index.js';
const id=(n:number)=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const ref=(localRef:string)=>({kind:'SOURCE' as const,localRef});
const parking=[-9,38] as [number,number],fork=[-8.999,38] as [number,number];
const a=[-8.998,38.001] as [number,number],b=[-8.997,38.002] as [number,number];
const provenance={source:'MANUAL' as const};
const approach=()=>({entityKind:'ACCESS_FEATURE' as const,featureKind:'APPROACH' as const,localRef:'approach',visibility:'MEMBERS' as const,
  approachId:id(1),name:'Alternatives',parking:ref('parking'),identityRevision:1,membershipRevision:3,
  segments:[{segmentId:id(10),revision:1,sections:[{mode:'FREE' as const,coordinates:[parking,fork]}]},
    {segmentId:id(11),revision:1,sections:[{mode:'FREE' as const,coordinates:[fork,a]}]},
    {segmentId:id(12),revision:1,sections:[{mode:'FREE' as const,coordinates:[fork,b]}]}],
  paths:[{pathId:id(20),segmentIds:[id(10),id(11)],geometryRevision:1,notesRevision:1,characteristicsRevision:1,
    coordinates:[parking,fork,a],distanceMetres:approachLength([parking,fork,a]),notes:'North finish',characteristics:[]},
  {pathId:id(21),segmentIds:[id(10),id(12)],geometryRevision:1,notesRevision:1,characteristicsRevision:1,
    coordinates:[parking,fork,b],distanceMetres:approachLength([parking,fork,b]),notes:'South finish',characteristics:[]}],
  owners:[{sector:ref('sector-a'),pathId:id(20),membershipRevision:3,preferenceTier:1,preferenceRevision:2},
    {sector:ref('sector-a'),pathId:id(21),membershipRevision:3,preferenceTier:2,preferenceRevision:2},
    {sector:ref('sector-b'),pathId:id(20),membershipRevision:3,preferenceTier:null,preferenceRevision:1}],provenance});
const envelope=()=>({schemaVersion:6 as const,contract:'topomare.rockdb.catalog-proposal.v6' as const,sourceSystem:'ROCKDEV' as const,
  characteristicRegistry:{contract:CHARACTERISTIC_REGISTRY_CONTRACT,version:CHARACTERISTIC_REGISTRY_VERSION,sha256:CHARACTERISTIC_REGISTRY_SHA256},
  sourceRecordId:'fixture-v6',sourceVersion:'1',idempotencyKey:'fixture-v6:1',submittedByUserId:id(2),
  changes:[...['sector-a','sector-b'].map(localRef=>({entityKind:'PLACE' as const,placeKind:'SECTOR' as const,localRef,
    visibility:'MEMBERS' as const,name:localRef,aliases:[],characteristics:[]})),
  {entityKind:'ACCESS_FEATURE' as const,featureKind:'PARKING' as const,localRef:'parking',visibility:'MEMBERS' as const,
    name:'Parking',servedPlaces:[ref('sector-a'),ref('sector-b')],geometry:{type:'Point' as const,coordinates:parking},provenance,characteristics:[]},approach()],
  provenance:[{kind:'FIELD_OBSERVATION' as const,reference:'fixture',observedAt:'2026-10-07T00:00:00Z'}]});

describe('Catalog proposal v6 and entry-free shared access v5',()=>{
  it('allows several paths per Sector and several Sectors per path',()=>{
    const parsed=CatalogProposalEnvelopeV6Schema.parse(envelope());
    const shared=parsed.changes.find(change=>'paths' in change)!;
    expect('owners' in shared&&shared.owners).toHaveLength(3);
    expect('paths' in shared&&shared.paths.every(path=>!('entryPoint' in path))).toBe(true);
  });
  it('requires unique Sector/path associations and coverage for every path',()=>{
    const duplicate=approach();duplicate.owners.push({...duplicate.owners[0]!});
    expect(CatalogSharedApproachChangeV5Schema.safeParse(duplicate).success).toBe(false);
    const uncovered=approach();uncovered.owners=uncovered.owners.filter(owner=>owner.pathId!==id(21));
    expect(CatalogSharedApproachChangeV5Schema.safeParse(uncovered).success).toBe(false);
  });
  it('does not reinterpret an entry-free proposal as v5',()=>{
    expect(CatalogProposalEnvelopeV5Schema.safeParse(envelope()).success).toBe(false);
  });
});
