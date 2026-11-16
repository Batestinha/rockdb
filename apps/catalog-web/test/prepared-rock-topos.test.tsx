import {renderToStaticMarkup} from 'react-dom/server';
import {beforeEach,describe,expect,it} from 'vitest';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {PreparedRockTopos,preparedRockTopos} from '../src/PreparedRockTopos.js';
import {publishPreferences} from '../src/workspace-preferences.js';

const sha='a'.repeat(64),rock={id:'rock',kind:'CLIFF',name:'Penedo do Boi',media:[],details:{}} as unknown as ExplorerItemV1;
function climb(id:string,rockId='rock',photoSha=sha,status='READY'):ExplorerItemV1{
 return {id,kind:'ROUTE',name:id,description:'Source route',media:[{id:'photo',kind:'PHOTO',sha256:photoSha,status}],
  details:{gradeValue:'6b',climb:{schemaVersion:1,ownership:'ROCK',rockId,routeId:null,sectorId:'sector',areaId:'area',regionId:'region',omissions:[],
   drawings:[{photoId:'photo',photoSha256:sha,points:[{x:.1,y:.9},{x:.2,y:.1}],label:'1'}]}}} as unknown as ExplorerItemV1;
}
describe('verified climb topos on the physical rock',()=>{
 beforeEach(()=>publishPreferences({language:'en'}));
 it('shows one accepted photo with the separate lines of its routes before editor conversion',()=>{
  const routes=[climb('Cinc segons'),climb('Another route')];
  expect(preparedRockTopos(rock,routes)).toHaveLength(1);
  const html=renderToStaticMarkup(<PreparedRockTopos rock={rock} related={routes} onSelect={()=>{}}/>);
  expect(html.match(/<img /gu)).toHaveLength(1);expect(html.match(/<polyline /gu)).toHaveLength(2);
  expect(html).toContain('/api/v1/explorer/media/'+sha);expect(html).toContain('Cinc segons');expect(html).toContain('Another route');
 });
 it('does not borrow another rock, mismatched image bytes or unfinished media',()=>{
  expect(preparedRockTopos(rock,[climb('other rock','elsewhere'),climb('wrong bytes','rock','b'.repeat(64)),climb('pending','rock',sha,'PENDING')])).toEqual([]);
 });
 it('respects an offline download that omitted the accepted image',()=>{
  const html=renderToStaticMarkup(<PreparedRockTopos rock={rock} related={[climb('Cinc segons')]}
   snapshot={{savedMediaSha256:[]} as unknown as import('../src/OfflineDownloads.js').OfflineSnapshot} onSelect={()=>{}}/>);
  expect(html).not.toContain('<img ');expect(html).toContain('This photo was not included in the download.');
 });
});
