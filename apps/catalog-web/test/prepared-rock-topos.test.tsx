import {renderToStaticMarkup} from 'react-dom/server';
import {beforeEach,describe,expect,it} from 'vitest';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {PreparedRockTopos,preparedRockTopos,rockTopoClimbIds} from '../src/PreparedRockTopos.js';
import {publishPreferences} from '../src/workspace-preferences.js';

const sha='a'.repeat(64),rock={id:'rock',kind:'CLIFF',name:'Penedo do Boi',media:[],details:{}} as unknown as ExplorerItemV1;
const proofId='10000000-0000-4000-8000-000000000001';
const preparation={schemaVersion:1,owner:'ROCKINGEST',recipe:'topo-cleanup-v1',sourceId:proofId,sourceDocumentId:proofId,
 originalSha256:'b'.repeat(64),outputSha256:sha,sourcePages:[1],cleanupId:proofId,verificationId:proofId,
 outcome:'CLEANED',reason:'Verified synthetic cleanup',lineMatchingSha256:'c'.repeat(64)};
function climb(id:string,rockId='rock',photoSha=sha,status='READY'):ExplorerItemV1{
 return {id,kind:'ROUTE',name:id,description:'Source route',media:[{id:'photo',kind:'PHOTO',sha256:photoSha,status}],
  details:{gradeValue:'6b',topoPreparation:[preparation],climb:{schemaVersion:1,ownership:'ROCK',rockId,routeId:null,sectorId:'sector',areaId:'area',regionId:'region',omissions:[],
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
 it('retains the original image and climb list without adding lines when cleanup is unverified',()=>{
  for(const proofs of [[],[{...preparation,outcome:'ORIGINAL_PRESERVED'}],[{...preparation,outputSha256:'d'.repeat(64)}]]){
   const route=climb('Unverified route');route.details.topoPreparation=proofs;
   const html=renderToStaticMarkup(<PreparedRockTopos rock={rock} related={[route]} onSelect={()=>{}}/>);
   expect(html).toContain('<img ');expect(html).not.toContain('<polyline ');
   expect(html).toContain('Unverified route');expect(html).toContain('cleanup not verified');
  }
 });
 it('does not borrow another rock, mismatched image bytes or unfinished media',()=>{
  expect(preparedRockTopos(rock,[climb('other rock','elsewhere'),climb('wrong bytes','rock','b'.repeat(64)),climb('pending','rock',sha,'PENDING')])).toEqual([]);
 });
 it('omits only topo rows from the separate climb list, preserving undrawn climbs',()=>{
  const host={...rock,media:[{id:'topo',kind:'TOPO',status:'READY'}]} as ExplorerItemV1;
  const problem=(id:string,details:Record<string,unknown>)=>({id,subjectId:id,kind:'PROBLEM',details,media:[]}) as unknown as ExplorerItemV1;
  const related=[problem('drawn',{topoId:'topo'}),problem('variant',{variantOfId:'drawn'}),problem('undrawn',{}),climb('prepared')];
  expect(rockTopoClimbIds(host,related)).toEqual(new Set(['drawn','variant','prepared']));
 });
 it('respects an offline download that omitted the accepted image',()=>{
  const html=renderToStaticMarkup(<PreparedRockTopos rock={rock} related={[climb('Cinc segons')]}
   snapshot={{savedMediaSha256:[]} as unknown as import('../src/OfflineDownloads.js').OfflineSnapshot} onSelect={()=>{}}/>);
  expect(html).not.toContain('<img ');expect(html).toContain('This photo was not included in the download.');
 });
});
