import {describe,expect,it} from 'vitest';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {explorerItemVerification,hierarchyPlaces} from '../src/explorer-hierarchy.js';

const item=(id:string,kind:string,details:Record<string,unknown>)=>({id,source:'ROCKEXPLORER',sourceId:id,subjectId:id,kind,name:id,description:'',
  parentId:null,rootIds:[],details,provenance:{owner:'ROCKEXPLORER'},geometry:{type:'Point',coordinates:[-9.43,38.79]},extent:null,
  lifecycle:'DEVELOPMENT_ADVANCED'}) as unknown as ExplorerItemV1;
const source='10000000-0000-4000-8000-000000000001';
const verification={unverified:[
  {field:'name',reason:'DOUBTFUL',sourceIds:[source],since:'2026-11-20T13:00:00Z'},
  {field:'characteristics',key:'LANDING',reason:'SETTLED_UNREVIEWED',sourceIds:[source],since:'2026-11-20T13:00:00Z',note:'landing read as flat or sloping'}]};

describe('unverified readings on RockDB (core 2.6.0)',()=>{
  it('passes a marked name to the shared map, and nothing for an unmarked one',()=>{
    const [marked,plain]=hierarchyPlaces([item('marked','SECTOR',{unverifiedName:true}),item('plain','SECTOR',{})]);
    expect(marked).toMatchObject({placeId:'marked',unverifiedName:true});
    expect(plain).not.toHaveProperty('unverifiedName');
  });
  it('reads the owner\'s marks for the shared list, and ignores anything malformed',()=>{
    expect(explorerItemVerification(item('climb','PROBLEM',{verification}))).toEqual(verification);
    expect(explorerItemVerification(item('climb','PROBLEM',{}))).toBeUndefined();
    expect(explorerItemVerification(item('climb','PROBLEM',{verification:{unverified:[{field:'line',reason:'DOUBTFUL',sourceIds:[source],since:'x'}]}}))).toBeUndefined();
  });
});
