// Runs from the immutable API image without database or network capabilities.
import {randomUUID} from 'node:crypto';
import {chromium} from 'playwright-core';
import {CollectionIndex,collectionCoverage,type ExplorerItemV1,type CollectionEditionManifest} from '@topomare/rockdb-contracts';
import {guidebookHtml} from './guidebook-template.js';
import {renderGuidebook} from './guidebook-service.js';
const source=randomUUID(),at=new Date().toISOString();
function item(kind:ExplorerItemV1['kind'],name:string,parent:ExplorerItemV1|null,details:Record<string,unknown>={}):ExplorerItemV1{
 const subjectId=randomUUID();return {id:`rockdev:${source}:${subjectId}`,subjectId,sourceId:source,source:'ROCKDEV',kind,name,parentId:parent?.id??null,
 description:'Recorded guidebook smoke fixture.',details,media:[],context:false,revision:1,updatedAt:at,rootIds:[],provenance:{},geometry:{type:'Point',coordinates:[-9,38]},extent:null};
}
const region=item('REGION','Print qualification',null),sector=item('SECTOR','Sector',region),boulder=item('BOULDER','Boulder',sector),problem=item('PROBLEM','Recorded 7A',boulder,{gradeValue:'7A'}),items=[region,sector,boulder,problem],index=new CollectionIndex(items);
const definition={schemaVersion:1 as const,contract:'rockdb.collection.v1' as const,name:'Print qualification',places:[region.id],filter:{type:'ALL' as const,children:[]}},selection=index.evaluate(definition);
const manifest:CollectionEditionManifest={schemaVersion:1,contract:'rockdb.collection-edition.v1',id:randomUUID(),definition,createdAt:at,revision:'a'.repeat(64),chunks:[],itemCount:items.length,problemCount:selection.problemCount,matches:selection.matches,coverageParts:collectionCoverage(index,[region.id]),media:[],byteSize:0};
const browser=await chromium.launch({executablePath:process.env.ROCKDB_CHROMIUM_EXECUTABLE??'/usr/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']});
try{for(const format of ['A5','A4'] as const){const pdf=await renderGuidebook(browser,await guidebookHtml(manifest,items,new Map(),format,'pt'),format,definition.name,'Continuação');if(pdf.bytes.subarray(0,4).toString()!=='%PDF'||pdf.pages<2)throw Error('Guidebook rendering failed');console.info(JSON.stringify({format,pages:pdf.pages,bytes:pdf.bytes.length,fonts:'bundled',network:false}));}}
finally{await browser.close();}
