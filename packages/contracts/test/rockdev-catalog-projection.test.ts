import {describe,expect,it} from 'vitest';
import {RockdevCatalogProjectionV1Schema,RockdevCatalogProjectionV2Schema} from '../src/rockdev-catalog-projection.js';
const root='10000000-0000-4000-8000-000000000001',parent='10000000-0000-4000-8000-000000000002';
const node={id:root,parentId:null,kind:'BOULDER',name:'Field boulder',description:'',lifecycle:'DEVELOPMENT_ADVANCED',rootIds:[root],context:false,
  geometry:null,extent:null,revision:1,updatedAt:'2026-10-17T00:00:00Z',details:{},media:[],provenance:{source:'DIRECT',scannerDerived:false}};
const payload={schemaVersion:1,contract:'rockdev.catalog-projection.v1',sourceId:root,snapshotId:parent,revision:1,previousSha256:null,createdAt:'2026-10-17T00:00:00Z',nodes:[node]};
describe('automatic projection boundary',()=>{
  it('accepts an unlocated advanced place without creating coordinates or approval fields',()=>{expect(RockdevCatalogProjectionV1Schema.parse(payload).nodes[0]!.geometry).toBeNull();});
  it.each([{...node,lifecycle:'DEVELOPMENT_STARTED'},{...node,parentId:root},{...node,parentId:parent},{...node,rootIds:[parent]}])('rejects incomplete and invalid closures',n=>{expect(RockdevCatalogProjectionV1Schema.safeParse({...payload,nodes:[n]}).success).toBe(false);});
  it('accepts a lower-stage parent only as supporting context',()=>{expect(RockdevCatalogProjectionV1Schema.safeParse({...payload,nodes:[{...node,parentId:parent},{...node,id:parent,kind:'AREA',lifecycle:'DEVELOPMENT_STARTED',context:true}]}).success).toBe(true);});
});
const publication={approvalId:'10000000-0000-4000-8000-000000000003',approvedRevision:1,approvedAt:'2026-10-17T00:00:00Z',origin:'CURATOR'};
const cutoverId='10000000-0000-4000-8000-000000000004',sha=(c:string)=>c.repeat(64);
const v2={...payload,schemaVersion:2,contract:'rockdev.catalog-projection.v2',transition:null,nodes:[{...node,publication}]};
describe('approved projection boundary',()=>{
  it.each(['POTENTIAL_UNVISITED','SCOUTED','DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED'])('accepts an approved root at %s',lifecycle=>{
    expect(RockdevCatalogProjectionV2Schema.safeParse({...v2,nodes:[{...node,lifecycle,publication}]}).success).toBe(true);});
  it('requires approval on roots and none on context',()=>{
    expect(RockdevCatalogProjectionV2Schema.safeParse({...v2,nodes:[{...node,publication:null}]}).success).toBe(false);
    expect(RockdevCatalogProjectionV2Schema.safeParse({...v2,nodes:[{...node,lifecycle:null,publication}]}).success).toBe(false);
    const context={...node,id:parent,kind:'AREA',lifecycle:null,context:true,rootIds:[root]};
    expect(RockdevCatalogProjectionV2Schema.safeParse({...v2,nodes:[{...node,parentId:parent,publication},{...context,publication:null}]}).success).toBe(true);
    expect(RockdevCatalogProjectionV2Schema.safeParse({...v2,nodes:[{...node,parentId:parent,publication},{...context,publication}]}).success).toBe(false);
    expect(RockdevCatalogProjectionV2Schema.safeParse({...v2,nodes:[{...node,parentId:parent,publication,rootIds:[root,parent]},{...context,publication:null}]}).success).toBe(false);
  });
  it('requires the transition to continue from the confirmed head with the exact skipped gap',()=>{
    const transition={fromContract:'rockdev.catalog-projection.v1',cutoverId,confirmedRevision:3,confirmedSha256:sha('a'),skippedRevisions:[4,5]};
    const first={...v2,revision:6,previousSha256:sha('a'),transition};
    expect(RockdevCatalogProjectionV2Schema.safeParse(first).success).toBe(true);
    expect(RockdevCatalogProjectionV2Schema.safeParse({...first,transition:{...transition,skippedRevisions:[4]}}).success).toBe(false);
    expect(RockdevCatalogProjectionV2Schema.safeParse({...first,transition:{...transition,skippedRevisions:[5,4]}}).success).toBe(false);
    expect(RockdevCatalogProjectionV2Schema.safeParse({...first,previousSha256:sha('b')}).success).toBe(false);
    expect(RockdevCatalogProjectionV2Schema.safeParse({...first,revision:3,transition:{...transition,skippedRevisions:[]}}).success).toBe(false);
    expect(RockdevCatalogProjectionV2Schema.safeParse({...v2,revision:1,previousSha256:null,transition:{...transition,confirmedRevision:0,confirmedSha256:null,skippedRevisions:[]}}).success).toBe(true);
    expect(RockdevCatalogProjectionV2Schema.safeParse({...v2,revision:2,previousSha256:null}).success).toBe(false);
  });
});
