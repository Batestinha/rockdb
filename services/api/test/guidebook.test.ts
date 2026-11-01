import {randomUUID,createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {describe,it,expect} from 'vitest';
import {chromium} from 'playwright-core';
import {CollectionIndex,collectionCoverage,type ExplorerItemV1,type CollectionEditionManifest} from '@topomare/rockdb-contracts';
import {verifiedGuideTopo,guidebookHtml,escapeHtml} from '../src/guidebook-template.js';
import {renderGuidebook} from '../src/guidebook-service.js';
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
});
