import {describe,expect,it} from 'vitest';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {filterMapItems,hierarchyPlaces} from '../src/explorer-hierarchy.js';

const early='DEVELOPMENT_STARTED',advanced='DEVELOPMENT_ADVANCED';
const item=(id:string,lifecycle:string|null,kind='BOULDER')=>({id,name:id,parentId:null,kind,lifecycle,details:{},
  geometry:{type:'Point',coordinates:[-9,38]},extent:null} as ExplorerItemV1);
const items=[item('early',early),item('advanced',advanced,'CLIFF'),item('legacy','SCOUTED'),item('unstaged',null),
  item('sector',early,'SECTOR'),item('gym',early,'CLIMBING_FACILITY'),item('search',early,'SEARCH_AREA'),
  item('archived','ARCHIVED'),item('busted-place','BUSTED')];
const ids=(hiddenStages:string[]=[],hiddenKinds:string[]=[])=>hierarchyPlaces(filterMapItems(items,{hiddenStages,hiddenKinds})).map(p=>p.placeId);
describe('RockDB development stage visibility',()=>{
  it('hides each stage independently, including its containers and legacy early places',()=>{
    expect(ids([early])).toEqual(['advanced','gym','search']);
    expect(ids([advanced])).toEqual(['early','legacy','unstaged','sector','gym','search']);
    expect(ids([early,advanced])).toEqual(['gym','search']);
    expect(ids()).toEqual(['early','advanced','legacy','unstaged','sector','gym','search']);
  });
  it('combines with kind controls without restoring archived or busted climbing places',()=>{
    expect(ids([early],['CLIFF'])).toEqual(['gym','search']);
    expect(ids([] ,['BOULDER','CLIMBING_FACILITY','SEARCH_AREA'])).toEqual(['advanced','sector']);
    expect(ids([early,advanced],['CLIMBING_FACILITY','SEARCH_AREA'])).toEqual([]);
  });
});
