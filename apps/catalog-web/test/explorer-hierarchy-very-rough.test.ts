import {describe,expect,it} from 'vitest';
import {hierarchyPlaces} from '../src/explorer-hierarchy.js';

const item=(id:string,details:Record<string,unknown>)=>({id,parentId:null,kind:'BOULDER',name:id,geometry:{type:'Point',coordinates:[-8,39]},extent:null,
  details,lifecycle:'DEVELOPMENT_ADVANCED'});
describe('very rough sketch points on the RockDB map',()=>{
  it('retains the owner discipline total when a map feed contains only the region',()=>{
    const disciplineMix={BOULDERING:12,SPORT:1,TRAD:8,UNKNOWN:0};
    const places=hierarchyPlaces([{...item('region',{disciplineMix}),kind:'REGION'}] as never);
    expect(places[0]?.disciplineMix).toEqual(disciplineMix);
  });
  it('marks only sketch places the owner calls very rough',()=>{
    const places=hierarchyPlaces([item('far',{sketch:true,veryRough:true}),item('near',{sketch:true,veryRough:false}),
      item('odd',{sketch:false,veryRough:true}),item('old',{sketch:true})] as never);
    expect(Object.fromEntries(places.map(p=>[p.placeId,[p.sketch,p.veryRough]]))).toEqual({far:[true,true],near:[true,false],odd:[false,false],old:[true,false]});
  });
});
