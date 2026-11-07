import {describe,it,expect,beforeEach} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {ExplorerRelated} from '../src/ExplorerDetails.js';
import {publishPreferences} from '../src/workspace-preferences.js';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
const base={source:'ROCKEXPLORER',sourceId:'source',subjectId:'subject',parentId:null,description:'',context:false,geometry:null,
  extent:null,revision:1,updatedAt:'2026-11-07T00:00:00Z',details:{},rootIds:[],media:[],lifecycle:'DEVELOPMENT_ADVANCED',provenance:{}};
describe('imported sector access',()=>{
 beforeEach(()=>publishPreferences({language:'en'}));
 it('shows unlocated parking and written directions without inventing a route button or a line',()=>{
  const item={...base,id:'sector',kind:'SECTOR',name:'Sector'} as ExplorerItemV1;
  const items=[{...base,id:'parking',kind:'PARKING',name:'Source parking',description:'By the gate',details:{places:['sector']}},
   {...base,id:'approach',parentId:'sector',kind:'APPROACH',name:'Source approach',description:'Follow the old wall',
    details:{sectors:['sector'],parkingId:'parking',sourceAccess:{minutes:5,metres:300,lineOrigin:null}}}] as ExplorerItemV1[];
  const html=renderToStaticMarkup(<ExplorerRelated item={item} items={items} total={2} showAccess error={false} more={()=>{}} retry={()=>{}} onSelect={()=>{}} onRoute={()=>{}}/>);
  for(const text of ['Source parking','By the gate','Source approach','Follow the old wall','Route not mapped','Location not mapped','5','300'])expect(html).toContain(text);
  expect(html).not.toContain('Route to here');
 });
});
