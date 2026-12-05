import {describe,expect,it} from 'vitest';
import {publicExplorerItem,publicExplorerItems,type ExplorerItemV1} from '@topomare/rockdb-contracts';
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
    const [marked,plain]=hierarchyPlaces([item('marked','SECTOR',{unverifiedName:true,verification}),item('plain','SECTOR',{}),
      item('unbound','SECTOR',{unverifiedName:true})]);
    expect(marked).toMatchObject({placeId:'marked',nameVerification:verification.unverified[0]});
    expect(plain?.nameVerification).toBeUndefined();
    expect(hierarchyPlaces([item('unbound','SECTOR',{unverifiedName:true})])).toEqual([]);
  });
  it('does not downgrade hidden or unbound public review in online or cached data',()=>{
    const marked=item('marked','ROUTE',{review:'MARKED_PENDING',verification});
    const hidden=item('hidden','CLIFF',{review:'PENDING'});
    const child={...item('child','ROUTE',{}),parentId:hidden.id,path:[{id:hidden.id,name:hidden.name,kind:hidden.kind}]};
    expect(publicExplorerItem(marked)).toBe(true);
    expect(publicExplorerItem(item('unbound','ROUTE',{review:'MARKED_PENDING'}))).toBe(false);
    expect(publicExplorerItems([marked,hidden,child])).toEqual([marked]);
  });
  it('requires the marked physical relation to name the same actual cliff and parent',()=>{
    const parent={id:'cliff',name:'Existing marked relation target',kind:'CLIFF'};
    const route={...item('route','ROUTE',{review:'MARKED_PENDING',climb:{rockId:parent.id},verification:{unverified:[
      {field:'climb',key:'rockId',reason:'DOUBTFUL',sourceIds:[source],since:'2026-11-20T13:00:00Z',evidenceIds:['lineage-row']}]}}),
      parentId:parent.id,path:[parent],geometry:null};
    expect(publicExplorerItem(route)).toBe(true);
    expect(publicExplorerItem({...route,path:[{...parent,kind:'SECTOR'}]})).toBe(false);
    expect(publicExplorerItem({...route,parentId:'different-cliff'})).toBe(false);
    expect(hierarchyPlaces([route])).toEqual([]);
  });
  it('reads the owner\'s marks for the shared list, and ignores anything malformed',()=>{
    expect(explorerItemVerification(item('climb','PROBLEM',{verification}))).toEqual(verification);
    expect(explorerItemVerification(item('climb','PROBLEM',{}))).toBeUndefined();
    expect(explorerItemVerification(item('climb','PROBLEM',{verification:{unverified:[{field:'line',reason:'DOUBTFUL',sourceIds:[source],since:'x'}]}}))).toBeUndefined();
  });
});
