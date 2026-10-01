import {describe,expect,it} from 'vitest';
import {CatalogRetainedApproachV4Schema,CatalogSharedApproachChangeV4Schema,approachLength} from '../src/index.js';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const coordinates:[number,number][]=[[-9,38],[-8.999,38.001]];
const input=()=>({entityKind:'ACCESS_FEATURE',featureKind:'APPROACH',localRef:`access:approach:${id(1)}`,visibility:'MEMBERS',
  approachId:id(1),name:'Converted historical approach',parking:{kind:'CATALOG',catalogEntityId:id(2),catalogVersion:1},identityRevision:1,membershipRevision:1,
  segments:[{segmentId:id(3),revision:1,sections:[{mode:'FREE',coordinates}]}],paths:[{pathId:id(4),
    entryPoint:{kind:'CATALOG',catalogEntityId:id(5),catalogVersion:1},segmentIds:[id(3)],geometryRevision:1,notesRevision:1,characteristicsRevision:1,
    coordinates,distanceMetres:approachLength(coordinates),notes:'Preserved note',characteristics:[{key:'APPROACH_SAFETY',valueSchemaVersion:1,
      value:{stars:2},geometryRevision:1,status:'ACTIVE',observedAt:null,actorUserId:null,
      legacyPublication:{proposalId:id(6),publishedAt:'2026-09-30T00:00:00Z'}}]}],
  owners:[{sector:{kind:'CATALOG',catalogEntityId:id(7),catalogVersion:1},pathId:id(4),membershipRevision:1,preferenceTier:null,preferenceRevision:1}],
  provenance:{source:'MANUAL'}});
describe('retained Catalog characteristic evidence',()=>{
  it('retains known historical ratings while exposing missing author and observation time',()=>{
    const parsed=CatalogRetainedApproachV4Schema.parse(input());
    expect(parsed.paths[0]!.characteristics[0]).toMatchObject({value:{stars:2},actorUserId:null,observedAt:null});
    expect(CatalogSharedApproachChangeV4Schema.safeParse(parsed).success).toBe(false);
  });
  it('requires retained publication evidence and keeps new authored proposals strict',()=>{
    const value=input();delete (value.paths[0]!.characteristics[0] as {legacyPublication?:unknown}).legacyPublication;
    expect(CatalogRetainedApproachV4Schema.safeParse(value).success).toBe(false);
    const authored=input(),c=authored.paths[0]!.characteristics[0]!;
    authored.paths[0]!.characteristics=[{...c,observedAt:'2026-10-01T00:00:00Z',actorUserId:id(8),legacyPublication:undefined} as never];
    expect(CatalogSharedApproachChangeV4Schema.safeParse(authored).success).toBe(false);
    delete (authored.paths[0]!.characteristics[0] as {legacyPublication?:unknown}).legacyPublication;
    expect(CatalogSharedApproachChangeV4Schema.safeParse(authored).success).toBe(true);
  });
});
