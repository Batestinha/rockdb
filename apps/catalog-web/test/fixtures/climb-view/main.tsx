import React from 'react';
import {createRoot} from 'react-dom/client';
import {ConfigProvider,theme} from 'antd';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {emptyRopedClimb,emptyRouteStructure} from '@topomare/rockexplorer/climbing/roped-model';
import {Explorer} from '../../../src/Explorer.js';
import {publishPreferences} from '../../../src/workspace-preferences.js';
import 'antd/dist/reset.css';
import '../../../src/styles.css';

const query=new URLSearchParams(location.search),language=query.get('language')==='pt'?'pt':'en';
const kind=query.get('kind')==='PROBLEM'?'PROBLEM':'ROUTE';
publishPreferences({language,theme:'dark'});
const base={source:'ROCKEXPLORER',sourceId:'source',description:'',context:false,geometry:null,extent:null,
 revision:1,updatedAt:'2026-11-16T00:00:00Z',details:{},rootIds:['region'],media:[],lifecycle:'DEVELOPMENT_ADVANCED',provenance:{}};
const path=[['region','REGION','Cabo da Roca'],['area','AREA','Farol Sul'],['sector','SECTOR','Arribas Direitas'],['rock','CLIFF','Penedo do Boi'],['climb','ROUTE','Cinc segons']]
 .map(([id,kind,name])=>({id,kind,name}));
if(kind==='PROBLEM'){path[3]={id:'rock',kind:'BOULDER',name:'Boulder fixture'};path[4]={id:'climb',kind,name:'Problem fixture'};}
const items=path.map((p,index)=>({...base,...p,subjectId:p.id,parentId:path[index-1]?.id??null,path:path.slice(0,index+1)})) as ExplorerItemV1[];
const sha='a'.repeat(64),climb=items[4]!;
climb.provenance={owner:'ROCKEXPLORER',sources:[{sourceId:'guide',subjectId:'climb',title:'Cabo da Roca'}],humanEdited:kind==='ROUTE'};
climb.geometry={type:'Point',coordinates:[-9,38]};items[3]!.geometry=climb.geometry;
climb.media=[{id:'photo',kind:'PHOTO',sha256:sha,status:'READY',attribution:'Synthetic browser fixture'}] as ExplorerItemV1['media'];
const proofId='11111111-1111-4111-8111-111111111111',preparation=query.get('preparation')??'CLEANED';
climb.details={gradeValue:'6b',roped:{...emptyRopedClimb(),protectionStyle:'TRAD'},route:emptyRouteStructure(),
 topoPreparation:preparation==='MISSING'?[]:[{schemaVersion:1,owner:'ROCKINGEST',recipe:'topo-cleanup-v1',sourceId:proofId,sourceDocumentId:proofId,
  originalSha256:'b'.repeat(64),outputSha256:preparation==='STALE'?'c'.repeat(64):sha,sourcePages:[1],cleanupId:proofId,verificationId:proofId,
  outcome:preparation==='ORIGINAL_PRESERVED'?'ORIGINAL_PRESERVED':'CLEANED',reason:'Synthetic browser proof',lineMatchingSha256:'d'.repeat(64)}],
 information:{schemaVersion:1,descents:[{id:'exit',kind:'DOWNCLIMB',text:'Downclimb the slab on the right.'}],
  history:[{id:'fa',kind:'FIRST_ASCENT',text:'First climbed by Ana.',dateText:'about 1998'}],
  accessRules:[{id:'rule',kind:'SITE_PRACTICE',text:'Keep the gate closed.'}]},
 climb:{schemaVersion:1,ownership:'ROCK',rockId:'rock',routeId:null,regionId:'region',areaId:'area',sectorId:'sector',omissions:[],locationHint:{description:'Synthetic region whereabouts',evidenceIds:['source']},
 drawings:[{photoId:'photo',photoSha256:sha,points:[{x:.2,y:.9},{x:.6,y:.1}],label:'1'}]}};
items[3]!.details={characteristics:[{key:'DRYING_TIME',valueSchemaVersion:1,resolution:'DIRECT',value:{observations:[{text:'Two or three days after rain.',minimumHours:48,maximumHours:72}]}}]};
items.push({...base,id:'parking',subjectId:'parking',kind:'PARKING',name:'Sector parking',parentId:null,
 description:'Park beside the old wall.',details:{places:['sector']},provenance:{owner:'ROCKEXPLORER'}},
 {...base,id:'approach',subjectId:'approach',kind:'APPROACH',name:'Sector approach',parentId:null,
 description:'Follow the signed path to the sector.',details:{sectors:['sector'],parkingId:'parking'},provenance:{owner:'ROCKEXPLORER'}});
const image='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#64756d"/></svg>');
createRoot(document.getElementById('root')!).render(<ConfigProvider theme={{algorithm:theme.darkAlgorithm}}>
 <Explorer session={{authenticated:true,user:{id:'11111111-1111-4111-8111-111111111111',displayName:'Browser fixture'}}}
  offlineSnapshot={{items,maps:{schemaVersion:1,contract:'topomare.maps-2d-provider.v1',revision:1,sources:[]},
   savedAt:'2026-11-16T00:00:00Z',revision:'fixture',savedMediaSha256:[sha],mediaUrls:{[sha]:image}}}/>
</ConfigProvider>);
