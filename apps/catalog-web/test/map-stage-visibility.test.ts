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
  it('never leaves a shown place containerless: a started chain over advanced boulders stays (Praia da Califórnia, 11-21)',()=>{
    const child=(id:string,lifecycle:string,kind:string,parentId:string)=>({...item(id,lifecycle,kind),parentId});
    const sesimbra=[item('Sesimbra',early,'REGION'),child('Praia da Califórnia e Cabo de Ares',early,'AREA','Sesimbra'),
      child('Praia da Califórnia',early,'SECTOR','Praia da Califórnia e Cabo de Ares'),
      ...[1,2,3,4,5,6].map(n=>child(`advanced ${n}`,advanced,'BOULDER','Praia da Califórnia')),
      ...[1,2].map(n=>child(`started ${n}`,early,'BOULDER','Praia da Califórnia')),
      // A started region with nothing advanced under it (Serra da Arrábida) is still hidden with its stage.
      item('Serra da Arrábida',early,'REGION'),child('Praias da Arrábida',early,'AREA','Serra da Arrábida'),child('rock',early,'BOULDER','Praias da Arrábida'),
      // An archived boulder never holds its container up.
      item('Empty',early,'SECTOR'),{...child('archived',advanced,'BOULDER','Empty'),lifecycle:'ARCHIVED'}];
    const shown=(hiddenStages:string[],hiddenKinds:string[]=[])=>hierarchyPlaces(filterMapItems(sesimbra,{hiddenStages,hiddenKinds})).map(p=>p.placeId);
    expect(shown([early])).toEqual(['Sesimbra','Praia da Califórnia e Cabo de Ares','Praia da Califórnia',...[1,2,3,4,5,6].map(n=>`advanced ${n}`)]);
    // Turning a kind off hides that kind, and the chain above it still shows.
    expect(shown([early],['AREA'])).toEqual(['Sesimbra','Praia da Califórnia',...[1,2,3,4,5,6].map(n=>`advanced ${n}`)]);
    expect(shown([early,advanced])).toEqual([]);
    expect(shown([]).length).toBe(15);
  });
  it('combines with kind controls without restoring archived or busted climbing places',()=>{
    expect(ids([early],['CLIFF'])).toEqual(['gym','search']);
    expect(ids([] ,['BOULDER','CLIMBING_FACILITY','SEARCH_AREA'])).toEqual(['advanced','sector']);
    expect(ids([early,advanced],['CLIMBING_FACILITY','SEARCH_AREA'])).toEqual([]);
  });
});
