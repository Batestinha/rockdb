import {describe,expect,it} from 'vitest';
import {ClimbingRecordSchema,MediaReferenceSchema} from '@topomare/rockexplorer/climbing/model';
import {ClimbingExplorerIndex} from '@topomare/rockexplorer/climbing/explorer';
import {explorerListNode} from '../src/Explorer.js';

const id=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const photo=MediaReferenceSchema.parse({id:id(1),assetId:id(1),kind:'PHOTO',provider:'CATALOG',status:'READY',
  revision:1,problemIds:[],sha256:'a'.repeat(64),byteSize:123,mimeType:'image/jpeg',attribution:'Source credit',
  documentaryPhoto:{sourceId:id(2),sourceDocumentId:id(3),sourceSubjectId:id(4),evidenceId:id(5),evidenceSha256:'b'.repeat(64),originalSha256:'c'.repeat(64)}});
const climb=ClimbingRecordSchema.parse({id:id(6),kind:'ROUTE',parentId:null,revision:1,name:'Route',description:'',visibility:'PUBLIC',
  stage:'DEVELOPMENT_ADVANCED',generated:false,spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
  sources:[{sourceId:id(2),subjectId:id(4)}],characteristics:[],media:[photo],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
const item=new ClimbingExplorerIndex([{record:climb,updatedAt:'2026-12-05T00:00:00.000Z'}],new Map(),'1').item(climb.id)!;
describe('documentary media list actions',()=>{
 it('opens a documentary-only record by a photo label, including an old offline item with the same full citation',()=>{
   expect(explorerListNode(item,[])).toMatchObject({mediaTargetId:item.id,mediaLabel:'View documentary photo'});
   const older={...item,media:item.media.map(({documentaryPhoto:_citation,...m})=>m)};
   expect(explorerListNode(older,[])).toMatchObject({mediaTargetId:item.id,mediaLabel:'View documentary photo'});
   expect(explorerListNode({...older,view:undefined,media:older.media},[])).toMatchObject({mediaTargetId:null});
 });
});
