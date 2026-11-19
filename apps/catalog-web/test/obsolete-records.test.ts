import {describe,it,expect} from 'vitest';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {catalogAccess} from '../src/catalog-access.js';
import {hierarchyPlaces} from '../src/explorer-hierarchy.js';

/** Obsolete records (user decision 2026-11-19): RockDB passes the owner's mark to the shared map, which draws it. */
const obsolete={reason:'LEGACY_PIPELINE',since:'2026-11-19T22:00:00.000Z',sourceIds:['1a830d69-7f0b-40c1-b1ce-0aecfb5bd36f']};
const item=(id:string,kind:string,details:Record<string,unknown>,geometry:unknown={type:'Point',coordinates:[-9.43,38.79]})=>({id,source:'ROCKEXPLORER',
  sourceId:id,subjectId:id,kind,name:id,description:'',parentId:kind==='SECTOR'?'area':null,rootIds:[],details,provenance:{owner:'ROCKEXPLORER'},geometry,extent:null,
  lifecycle:'DEVELOPMENT_ADVANCED'}) as unknown as ExplorerItemV1;
describe('obsolete records on the RockDB map',()=>{
  it('marks only the obsolete place; its children inherit nothing',()=>{
    const places=hierarchyPlaces([item('area',{obsolete},null),{...item('sector',{}),kind:'SECTOR'}]);
    expect(Object.fromEntries(places.map(p=>[p.placeId,p.obsolete]))).toEqual({area:true,sector:false});
  });
  it('passes the mark to the shared access overlay for parkings and approaches',()=>{
    const p2=item('p2','PARKING',{places:['s1'],obsolete}),current=item('current','PARKING',{places:['s1']});
    const walk=item('walk','APPROACH',{sectors:['s1'],parkingId:'p2',preferred:false,obsolete},{type:'LineString',coordinates:[[-9.43,38.79],[-9.431,38.791]]});
    const access=catalogAccess([p2,current,walk],{id:'s1',kind:'SECTOR'});
    expect(Object.fromEntries(access.parkings.map(p=>[p.id,p.obsolete]))).toEqual({p2:true,current:false});
    expect(access.lines.map(l=>[l.id,l.obsolete,l.preferred])).toEqual([['walk',true,false]]);
  });
});
