import {describe,expect,it} from 'vitest';
import {hierarchyPlaces} from '../src/explorer-hierarchy.js';

const item=(id:string,details:Record<string,unknown>)=>({id,parentId:null,kind:'BOULDER',name:id,geometry:{type:'Point',coordinates:[-8,39]},extent:null,
  details,lifecycle:'DEVELOPMENT_ADVANCED'});
describe('very rough sketch points on the RockDB map',()=>{
  it('marks only sketch places the owner calls very rough',()=>{
    const places=hierarchyPlaces([item('far',{sketch:true,veryRough:true}),item('near',{sketch:true,veryRough:false}),
      item('odd',{sketch:false,veryRough:true}),item('old',{sketch:true})] as never);
    expect(Object.fromEntries(places.map(p=>[p.placeId,[p.sketch,p.veryRough]]))).toEqual({far:[true,true],near:[true,false],odd:[false,false],old:[true,false]});
  });
});
