import {describe,expect,it} from 'vitest';
import {RockdevCatalogProjectionV1Schema} from '../src/rockdev-catalog-projection.js';
const root='10000000-0000-4000-8000-000000000001',parent='10000000-0000-4000-8000-000000000002';
const node={id:root,parentId:null,kind:'BOULDER',name:'Field boulder',description:'',lifecycle:'DEVELOPMENT_ADVANCED',rootIds:[root],context:false,
  geometry:null,extent:null,revision:1,updatedAt:'2026-10-17T00:00:00Z',details:{},media:[],provenance:{source:'DIRECT',scannerDerived:false}};
const payload={schemaVersion:1,contract:'rockdev.catalog-projection.v1',sourceId:root,snapshotId:parent,revision:1,previousSha256:null,createdAt:'2026-10-17T00:00:00Z',nodes:[node]};
describe('automatic projection boundary',()=>{
  it('accepts an unlocated advanced place without creating coordinates or approval fields',()=>{expect(RockdevCatalogProjectionV1Schema.parse(payload).nodes[0]!.geometry).toBeNull();});
  it.each([{...node,lifecycle:'DEVELOPMENT_STARTED'},{...node,parentId:root},{...node,parentId:parent},{...node,rootIds:[parent]}])('rejects incomplete and invalid closures',n=>{expect(RockdevCatalogProjectionV1Schema.safeParse({...payload,nodes:[n]}).success).toBe(false);});
  it('accepts a lower-stage parent only as supporting context',()=>{expect(RockdevCatalogProjectionV1Schema.safeParse({...payload,nodes:[{...node,parentId:parent},{...node,id:parent,kind:'AREA',lifecycle:'DEVELOPMENT_STARTED',context:true}]}).success).toBe(true);});
});
