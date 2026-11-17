import {renderToStaticMarkup} from 'react-dom/server';
import {beforeEach,describe,expect,it} from 'vitest';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {ExplorerDetailNavigation} from '../src/ClimbLocation.js';
import {publishPreferences} from '../src/workspace-preferences.js';

const region={id:'region',kind:'REGION',name:'Cabo da Roca'},area={id:'area',kind:'AREA',name:'Farol Sul'},
 sector={id:'sector',kind:'SECTOR',name:'Arribas Direitas'},rock={id:'rock',kind:'CLIFF',name:'Penedo do Boi'};
function render(kind:string){
 const host=kind==='PROBLEM'?{...rock,kind:'BOULDER',name:'Test boulder'}:rock;
 const item=(kind==='CLIFF'?{...rock,parentId:'sector',path:[region,area,sector,rock]}:
  {id:'climb',kind,name:'Cinc segons',parentId:'rock',path:[region,area,sector,host,{id:'climb',kind,name:'Cinc segons'}]}) as ExplorerItemV1;
 return renderToStaticMarkup(<ExplorerDetailNavigation item={item} related={[]} active="media"
  onChange={()=>{}} onSelect={()=>{}} onHighlight={()=>{}}/>);
}
describe('climbs are lines on a physical rock',()=>{
 beforeEach(()=>publishPreferences({language:'en'}));
 it.each(['PROBLEM','ROUTE','PITCH'])('gives %s one physical host link without a geographic breadcrumb or container tabs',kind=>{
  const html=render(kind);
  expect(html).toContain(kind==='PROBLEM'?'Test boulder':'Penedo do Boi');
  for(const name of ['Cabo da Roca','Farol Sul','Arribas Direitas'])expect(html).not.toContain(name);
  expect(html).not.toContain('rockexplorer-breadcrumb');
  expect(html).not.toContain('Cinc segons');
  expect(html).not.toContain('Place sections');
  expect(html).not.toContain('Photos &amp; Topos');
 });
 it('retains the place tabs for a physical cliff',()=>{
  const html=render('CLIFF');expect(html).toContain('Place sections');expect(html).toContain('Climbing');expect(html).toContain('Parking and Approach');expect(html).toContain('History');expect(html).toContain('Sources');
 });
});
