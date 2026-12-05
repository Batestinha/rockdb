import {randomUUID,createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {describe,it,expect} from 'vitest';
import {chromium} from 'playwright-core';
import {CollectionIndex,collectionCoverage,type ExplorerItemV1,type CollectionEditionManifest} from '@topomare/rockdb-contracts';
import {guideClimbDrawings,verifiedGuideTopo,guidebookHtml,guideMapPlans,guideMapMediaKey,escapeHtml,guideDistance,guideGradeRank,unnamedPlace} from '../src/guidebook-template.js';
import {renderGuidebook,guidebookFilename,guidebookDisposition} from '../src/guidebook-service.js';
const source=randomUUID(),id=(v:string)=>`rockdev:${source}:${v}`,now='2026-10-24T12:00:00.000Z';
const node=(kind:string,name:string,parent:ExplorerItemV1|null,details:Record<string,unknown>={}):ExplorerItemV1=>{const subjectId=randomUUID();return {id:id(subjectId),subjectId,sourceId:source,source:'ROCKDEV',kind,name,parentId:parent?.id??null,description:'',details,media:[],context:false,revision:1,updatedAt:now,rootIds:[],provenance:{},geometry:{type:'Point',coordinates:[-9,38]},extent:null};};
const region=node('REGION','Recorded region',null),sector=node('SECTOR','Sector with access',region),boulder=node('BOULDER','First boulder',sector),p1=node('PROBLEM','Selected 7A',boulder,{gradeValue:'7A',number:1}),p2=node('PROBLEM','Unselected 6A',boulder,{gradeValue:'6A',number:2});
const media={id:randomUUID(),kind:'TOPO' as const,status:'READY' as const,sha256:'a'.repeat(64),revisionId:randomUUID(),byteSize:1,mimeType:'image/png' as const,attribution:'Recorded photographer'};
p1.details.topoId=media.id;p2.details.topoId=media.id;
boulder.media=[media];boulder.details.topoPresentations={[media.id]:{schemaVersion:1,photoId:randomUUID(),documentId:media.id,revisionId:media.revisionId,sha256:media.sha256,routes:[p1,p2].map((p,i)=>({problemId:p.subjectId,number:i+1,color:'#123456',labelDrawn:true,name:p.name,grade:String(p.details.gradeValue)}))}};
describe('frozen guidebook presentation',()=>{
 it('accepts only the exact rendered document, image hash, revision and problem numbering',()=>{
  expect(verifiedGuideTopo(boulder,media,[p1,p2])).toBeDefined();
  for(const changed of [{...media,sha256:'b'.repeat(64)},{...media,revisionId:randomUUID()}])expect(verifiedGuideTopo(boulder,changed,[p1,p2])).toBeUndefined();
  expect(verifiedGuideTopo(boulder,media,[{...p1,details:{...p1.details,number:8}},p2])).toBeUndefined();
  expect(verifiedGuideTopo(boulder,media,[p1])).toBeUndefined();
 });
 it('exports only the accepted lines bound to the exact climb photograph',()=>{
  const photo={...media,id:randomUUID(),kind:'PHOTO' as const};
  const details={schemaVersion:1,ownership:'ROCK',sectorId:sector.id,areaId:null,regionId:null,rockId:boulder.id,routeId:null,omissions:[],
   drawings:[{photoId:photo.id,photoSha256:photo.sha256,points:[{x:.1,y:.8},{x:.6,y:.2}]}]};
  const climb={...p1,media:[photo],details:{...p1.details,climb:details}};
  expect(guideClimbDrawings(climb)).toHaveLength(1);
  expect(guideClimbDrawings({...climb,media:[{...photo,sha256:'0'.repeat(64)}]})).toEqual([]);
 });

 it('prints an attributed selected documentary photo separately without granting it topo or line authority',async()=>{
  const doc={...media,id:randomUUID(),kind:'PHOTO' as const,sha256:'e'.repeat(64),revisionId:null,mimeType:'image/jpeg' as const,
    attribution:'Credit <authored>',documentaryPhoto:{sourceId:randomUUID(),sourceDocumentId:randomUUID(),sourceSubjectId:randomUUID(),
      evidenceId:randomUUID(),evidenceSha256:'c'.repeat(64),originalSha256:'d'.repeat(64)}};
  const details={schemaVersion:1,ownership:'ROCK',sectorId:sector.id,areaId:null,regionId:null,rockId:boulder.id,routeId:null,omissions:[],
    drawings:[{photoId:doc.id,photoSha256:doc.sha256,points:[{x:.1,y:.8},{x:.6,y:.2}]}]};
  const climb={...p1,media:[doc],details:{...p1.details,climb:details}};
  expect(guideClimbDrawings(climb)).toEqual([]);
  expect(verifiedGuideTopo(climb,doc,[p1,p2])).toBeUndefined();
  const items=[region,sector,boulder,climb,p2],definition={schemaVersion:1 as const,contract:'rockdb.collection.v1' as const,
    name:'Photo fixture',places:[region.id],filter:{type:'ALL' as const,children:[]}},index=new CollectionIndex(items),selection=index.evaluate(definition);
  const manifest:CollectionEditionManifest={schemaVersion:1,contract:'rockdb.collection-edition.v1',id:randomUUID(),
    definition,createdAt:now,revision:'a'.repeat(64),chunks:[],itemCount:items.length,problemCount:selection.problemCount,matches:selection.matches,
    coverageParts:collectionCoverage(index,[region.id]),media:[],byteSize:0};
  const html=await guidebookHtml(manifest,items,new Map([[doc.sha256,{bytes:Buffer.from('fixture'),type:'image/jpeg'}]]),'A5','en');
  expect(html).toContain('class="block topo documentary keep"');
  expect(html).toContain('Documentary photo · Credit &lt;authored&gt;');
  expect(html).toContain('alt="Selected 7A · Documentary photo"');
  expect(html).not.toContain('class="prepared-topo"');
  const missing=await guidebookHtml(manifest,items,new Map(),'A5','en');
  expect(missing).not.toContain('class="block topo documentary keep"');
 });
 it('escapes recorded content without translating it',()=>expect(escapeHtml('<img src=x onerror="x">')).toBe('&lt;img src=x onerror=&quot;x&quot;&gt;'));
 it('labels unselected topo lines, uses the shared filter count, and generates A4/A5 from one edition',async()=>{
  const bytes=await readFile(new URL('./fixtures/source-evidence.png',import.meta.url));media.byteSize=bytes.length;media.sha256=createHash('sha256').update(bytes).digest('hex');(boulder.details.topoPresentations as any)[media.id].sha256=media.sha256;
  const second=node('BOULDER','Second boulder',sector),p3=node('PROBLEM','Selected 7B',second,{gradeValue:'7B',characteristics:[{key:'LANDING',value:{stars:3}}]});second.geometry={type:'Point',coordinates:[-8.999,38.001]};
  p1.description='Recorded names and descriptions stay unchanged. '.repeat(250);const items=[region,sector,boulder,p1,p2,second,p3],definition={schemaVersion:1 as const,contract:'rockdb.collection.v1' as const,name:'Field guide fixture',places:[region.id],filter:{type:'GRADE' as const,minimum:{value:'6A',inclusive:false}}},index=new CollectionIndex(items),selection=index.evaluate(definition);
  const manifest:CollectionEditionManifest={schemaVersion:1,contract:'rockdb.collection-edition.v1',id:randomUUID(),definition,createdAt:now,revision:'a'.repeat(64),chunks:[],itemCount:items.length,problemCount:selection.problemCount,matches:selection.matches,coverageParts:collectionCoverage(index,[region.id]),media:[],byteSize:0};
  const photos=new Map([[media.sha256,{bytes,type:'image/png'}]]),html=await guidebookHtml(manifest,items,photos,'A5','en');expect(html).toContain('Not selected');expect(html).toContain('No verified topo or reference photo available');expect(html).toContain('font-size:10pt');expect(html).not.toContain('<h3 id="'+p2.id);
  if(!process.env.ROCKDB_GUIDEBOOK_TEST_CHROMIUM)return;
  const browser=await chromium.launch({executablePath:process.env.ROCKDB_GUIDEBOOK_TEST_CHROMIUM,headless:true,args:['--no-sandbox']});
  try{for(const format of ['A5','A4'] as const){const rendered=await renderGuidebook(browser,await guidebookHtml(manifest,items,photos,format,'en'),format,manifest.definition.name,'Continued',photos);expect(rendered.pages).toBeGreaterThan(3);expect(rendered.bytes.subarray(0,4).toString()).toBe('%PDF');if(process.env.ROCKDB_GUIDEBOOK_TEST_OUTPUT)await writeFile(process.env.ROCKDB_GUIDEBOOK_TEST_OUTPUT+'/guidebook-'+format+'.pdf',rendered.bytes);}}
  finally{await browser.close();}
 },120000);
 it('formats distances, orders older grades below 6A and ungraded last',()=>{
  expect(guideDistance(153.07918065403516)).toBe('153 m');expect(guideDistance(1234)).toBe('1.2 km');
  const order=['?','6A','V+','7A','V','IV'].sort((a,b)=>{const x=guideGradeRank(a),y=guideGradeRank(b);return x===y?0:x<y?-1:1;});
  expect(order).toEqual(['IV','V','V+','6A','7A','?']);
  // A project comes after every ranked grade and before ungraded; a range ranks by its lower grade.
  const sorted=['?','Proj','7A','6B/6C','6A','III/IV','7C/8A',''].sort((a,b)=>{const x=guideGradeRank(a),y=guideGradeRank(b);return x===y?0:x<y?-1:1;});
  expect(sorted).toEqual(['III/IV','6A','6B/6C','7A','7C/8A','Proj','?','']);
  expect(guideGradeRank('6B/6C')).toBe(guideGradeRank('6B'));expect(guideGradeRank('Proj')).toBeLessThan(guideGradeRank('?'));
 });
 it('includes canonical parking linked from outside the selected sector',()=>{
  const canonical=(kind:string,name:string,parent:ExplorerItemV1|null,details:Record<string,unknown>={})=>{
   const item=node(kind,name,parent,details);return {...item,id:item.subjectId,provenance:{owner:'ROCKEXPLORER'}};
  };
  const area=canonical('AREA','Coast',null),sector=canonical('SECTOR','Climbing sector',area),rock=canonical('BOULDER','Rock',sector),climb=canonical('PROBLEM','Climb',rock);
  const parking=canonical('PARKING','Shared parking',area),approach=canonical('APPROACH','Way in',sector,{sectors:[sector.id],parkingId:parking.id});
  parking.geometry={type:'Point',coordinates:[-9.1,38.1]};
  approach.geometry={type:'LineString',coordinates:[[-9.1,38.1],[-9,38]]};
  const items=[area,sector,rock,climb,parking,approach],definition={schemaVersion:1 as const,contract:'rockdb.collection.v1' as const,name:'Canonical access',places:[sector.id],filter:{type:'ALL' as const,children:[]}},index=new CollectionIndex(items),selection=index.evaluate(definition);
  const manifest:CollectionEditionManifest={schemaVersion:1,contract:'rockdb.collection-edition.v1',id:randomUUID(),definition,createdAt:now,revision:'a'.repeat(64),chunks:[],itemCount:items.length,problemCount:selection.problemCount,matches:selection.matches,coverageParts:collectionCoverage(index,[sector.id]),media:[],byteSize:0};
  const plan=guideMapPlans(manifest,items).find(p=>p.key==='sector:'+sector.id)!;
  expect(plan.parkings).toEqual([{name:'Shared parking',coordinate:[-9.1,38.1]}]);
  expect(plan.bounds[0]).toBe(-9.1);expect(plan.bounds[3]).toBe(38.1);
 });
 it('names the PDF after the collection, format and edition date',()=>{
  const name=guidebookFilename('Praia da Califórnia - Test #1','A5','2026-11-01T13:16:23.002Z');
  expect(name).toBe('Praia da Califórnia - Test #1 · A5 · 2026-11-01.pdf');expect(guidebookFilename('a/b:c','A4',null)).toBe('a b c · A4.pdf');
  const header=guidebookDisposition(name);expect(header).toContain('filename="Praia da California - Test #1 - A5 - 2026-11-01.pdf"');expect(header).toContain("filename*=UTF-8''Praia%20da%20Calif%C3%B3rnia");
 });
 it('lists a sector\'s own climbs that nothing places under their sector, as Por localizar, and nowhere else',async()=>{
  // 11-21: sector-owned climbs (on no rock, no point) were printed after the whole guide with nothing saying where they are.
  const r=node('REGION','Region',null),s=node('SECTOR','Bosque Encantado',r),b=node('BOULDER','Placed boulder',s);
  const placed=node('PROBLEM','On the boulder',b,{gradeValue:'6A'}),listed=node('PROBLEM','Choupana',s,{gradeValue:'6B'});
  placed.geometry=null;listed.geometry=null;listed.description='Listed in the guide without a position.';
  const items=[r,s,b,placed,listed],definition={schemaVersion:1 as const,contract:'rockdb.collection.v1' as const,name:'Listed only',places:[r.id],filter:{type:'ALL' as const,children:[]}},index=new CollectionIndex(items),selection=index.evaluate(definition);
  const manifest:CollectionEditionManifest={schemaVersion:1,contract:'rockdb.collection-edition.v1',id:randomUUID(),definition,createdAt:now,revision:'a'.repeat(64),chunks:[],itemCount:items.length,problemCount:selection.problemCount,matches:selection.matches,coverageParts:collectionCoverage(index,[r.id]),media:[],byteSize:0};
  const html=await guidebookHtml(manifest,items,new Map(),'A5','pt');
  const heading=html.indexOf('<h2>Por localizar</h2>'),sectorAt=html.indexOf('>Bosque Encantado</h1>'),climbAt=html.indexOf('Choupana');
  expect(heading).toBeGreaterThan(sectorAt);expect(climbAt).toBeGreaterThan(heading);expect(sectorAt).toBeGreaterThan(0);
  // Its body heading is the one its index entries link to, and it is printed once.
  expect(html.match(new RegExp(`<h3 id="[^"]+">Choupana`,'gu'))).toHaveLength(1);
  expect(html.indexOf('Choupana')).toBeLessThan(html.indexOf('id="problem-index"'));
  expect(html).toContain('Listed in the guide without a position.');
  // A climb on its rock is not listed as unlocated.
  expect(html.slice(heading,html.indexOf('id="problem-index"'))).not.toContain('On the boulder');
 });
 it('states the tide once, resolves problem mentions, labels index entries with their boulder and numbers only named places',async()=>{
  const r=node('REGION','Region',null),b=node('BOULDER','High Tide',r,{characteristics:[{key:'TIDE_DEPENDENT',value:{}}]}),unnamed=node('BOULDER','Boulder 38.440000, -9.090118',r);
  const a=node('PROBLEM','Problem 1',b,{gradeValue:'6A',characteristics:[{key:'TIDE_DEPENDENT',value:{}}]}),c=node('PROBLEM','Problem 1',unnamed,{gradeValue:'V'});
  c.description=`Same start as [[problem:${a.subjectId}]], exit left`;
  const items=[r,b,unnamed,a,c],definition={schemaVersion:1 as const,contract:'rockdb.collection.v1' as const,name:'Mentions',places:[r.id],filter:{type:'ALL' as const,children:[]}},index=new CollectionIndex(items),selection=index.evaluate(definition);
  const manifest:CollectionEditionManifest={schemaVersion:1,contract:'rockdb.collection-edition.v1',id:randomUUID(),definition,createdAt:now,revision:'a'.repeat(64),chunks:[],itemCount:items.length,problemCount:selection.problemCount,matches:selection.matches,coverageParts:collectionCoverage(index,[r.id]),media:[],byteSize:0};
  const html=await guidebookHtml(manifest,items,new Map(),'A5','en');
  expect(html).not.toContain('Tide dependent · Tide dependent');expect(html).not.toContain('[[problem:');expect(html).toContain('Same start as <a href=');
  expect(html).toContain('— High Tide');expect(html).toContain('— Unnamed boulder');
  expect(unnamedPlace(unnamed.name)).toBe(true);expect(unnamedPlace('High Tide')).toBe(false);
  expect(html).toContain('data-section="Problem index"');
 });
 it('frames each sector map around its boulders, parking and approaches, fades siblings and numbers named places only',async()=>{
  const point=(x:number,y:number)=>({type:'Point',coordinates:[x,y]}),square=(x:number,y:number,d=.001)=>({type:'Polygon',coordinates:[[[x,y],[x+d,y],[x+d,y+d],[x,y+d],[x,y]]]});
  const area=node('AREA','Coast',null),sectorA=node('SECTOR','Sector A',area),sectorB=node('SECTOR','Sector B',area);sectorA.extent=square(-9.09,38.44) as never;sectorB.extent=square(-9.08,38.44) as never;
  const named=node('BOULDER','High Tide',sectorA),unnamed=node('BOULDER','Boulder 38.440000, -9.090118',sectorA);named.geometry=point(-9.0895,38.4405) as never;unnamed.geometry=point(-9.0893,38.4402) as never;
  const problem=node('PROBLEM','Problem',named,{gradeValue:'6A'}),other=node('PROBLEM','Other',unnamed,{gradeValue:'V'});
  const parking=node('PARKING','Far parking',null,{places:[sectorA.subjectId]});parking.geometry=point(-9.1,38.45) as never;
  const approach=node('APPROACH','Way in',sectorA,{sectors:[sectorA.subjectId],parkingId:parking.subjectId});approach.geometry={type:'LineString',coordinates:[[-9.1,38.45],[-9.0895,38.4405]]} as never;
  const items=[area,sectorA,sectorB,named,unnamed,problem,other,parking,approach],definition={schemaVersion:1 as const,contract:'rockdb.collection.v1' as const,name:'Maps',places:[sectorA.id],filter:{type:'ALL' as const,children:[]}},index=new CollectionIndex(items),selection=index.evaluate(definition);
  const manifest:CollectionEditionManifest={schemaVersion:1,contract:'rockdb.collection-edition.v1',id:randomUUID(),definition,createdAt:now,revision:'a'.repeat(64),chunks:[],itemCount:items.length,problemCount:selection.problemCount,matches:selection.matches,coverageParts:collectionCoverage(index,[sectorA.id]),media:[],byteSize:0};
  const plans=guideMapPlans(manifest,items),plan=plans.find(p=>p.key==='sector:'+sectorA.id)!;
  expect(plans.map(p=>p.key)).toEqual(['sector:'+sectorA.id]);
  expect(plan.bounds).toEqual([-9.1,38.44,-9.089,38.45]);
  expect(plan.footprints.map(f=>[f.name,f.active,f.faded])).toEqual([['Sector A',true,false],['Sector B',false,true]]);
  expect(plan.markers.map(m=>m.label)).toEqual(['1',undefined]);expect(plan.parkings).toEqual([{name:'Far parking',coordinate:[-9.1,38.45]}]);expect(plan.lines).toHaveLength(1);
  const key=guideMapMediaKey(plan.key),html=await guidebookHtml(manifest,items,new Map([[key,{bytes:Buffer.from('x'),type:'image/png'}]]),'A5','en',{plans,attribution:'© OpenStreetMap'});
  expect(html).toContain('https://guidebook-media.invalid/'+key);expect(html).toContain('map-key');expect(html).toContain('Map data: © OpenStreetMap');expect(html).not.toContain('<svg');
  const fallback=await guidebookHtml(manifest,items,new Map(),'A5','en',{plans});expect(fallback).toContain('<svg');
 });
});
