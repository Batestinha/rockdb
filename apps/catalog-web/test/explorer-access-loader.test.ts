import {describe,it,expect,vi} from 'vitest';
const request=vi.hoisted(()=>vi.fn());
vi.mock('../src/catalog-request.js',()=>({catalogRequest:request}));
import {loadSectorAccess} from '../src/explorer-access-loader.js';
const source='10000000-0000-4000-8000-000000000001';
const parking=(id:string)=>({id:`rockdev:${source}:${id}`,source:'ROCKDEV',sourceId:source,subjectId:id,kind:'PARKING',name:id,description:'',parentId:null,rootIds:[],details:{},provenance:{},geometry:{type:'Point',coordinates:[-9,38]},extent:null,media:[],revision:1,updatedAt:'2026-11-14T12:00:00Z',context:false});
const page=(items:unknown[],total:number,offset=0)=>({schemaVersion:1,contract:'rockdb.explorer-page.v1',items,total,offset,limit:500,revision:'fixture',unlocated:0});
describe('complete sector access for camera framing',()=>{
 it('loads parking pages and approaches without fetching all climbs',async()=>{
   request.mockReset().mockResolvedValueOnce(page([parking('near')],2)).mockResolvedValueOnce(page([parking('far')],2,1)).mockResolvedValueOnce(page([],0));
   const records=await loadSectorAccess('sector',new AbortController().signal);
   expect(records.map(item=>item.name)).toEqual(['near','far']);
   expect(request.mock.calls.map(([url])=>{const query=new URL(url,'https://fixture.invalid').searchParams;return [query.get('kind'),query.get('related'),query.get('offset')];})).toEqual([['PARKING','sector','0'],['PARKING','sector','1'],['APPROACH','sector','0']]);
 });
 it('rejects an incomplete page instead of framing a partial parking set',async()=>{
   request.mockReset().mockResolvedValueOnce(page([],1));
   await expect(loadSectorAccess('sector',new AbortController().signal)).rejects.toThrow('incomplete');
 });
 it('stops loading when selection or user intent cancels the request',async()=>{
   const controller=new AbortController();request.mockReset().mockImplementationOnce(async()=>{controller.abort();return page([parking('near')],2);});
   await expect(loadSectorAccess('sector',controller.signal)).rejects.toThrow();expect(request).toHaveBeenCalledTimes(1);
 });
});
