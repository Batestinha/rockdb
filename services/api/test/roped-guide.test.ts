import {describe,it,expect} from 'vitest';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {CollectionIndex} from '@topomare/rockdb-contracts';
import {emptyRopedClimb,emptyRouteStructure} from '@topomare/rockexplorer/climbing/roped-model';
import {convertRouteGrade} from '@topomare/rockexplorer/climbing/route-grades';
import {ropedGuide} from '../src/roped-guide.js';
const node=(id:string,kind:string,parentId:string|null,details:Record<string,unknown>={}):ExplorerItemV1=>({id,kind,parentId,name:id,description:'',source:'ROCKEXPLORER',sourceId:id,subjectId:id,context:false,geometry:null,extent:null,revision:1,updatedAt:'2026-11-11T00:00:00Z',details,rootIds:[],media:[],provenance:{owner:'ROCKEXPLORER'}});
describe('roped saved editions',()=>{
 const pitch=node('p1','PITCH','route',{gradeSystem:'French',gradeValue:'6b/6b+',roped:{...emptyRopedClimb(),lengthMetres:35}});
 const route=node('route','ROUTE','cliff',{gradeSystem:'French',gradeValue:'6b/6b+',pitchCount:1,protectionStyle:'TRAD',roped:{...emptyRopedClimb(),protectionStyle:'TRAD',gearNotes:'Cams <small>'},route:{...emptyRouteStructure(),pitchIds:['p1'],pitchSequenceComplete:true,startSegmentIds:['walk'],descents:[{id:'descent',name:'East',steps:[{kind:'RAPPEL',directions:'Two stages',fromBelayId:null,toBelayId:null,lengthMetres:30}]}]}});
 const items=[node('cliff','CLIFF',null),route,pitch,node('walk','PATH_SEGMENT',null)];
 it.each([['en','Traditional'],['pt','Clássica']] as const)('names traditional climbing in %s editions',(language,label)=>{
  const html=ropedGuide(route,items,language);expect(html).toContain(label);expect(html).not.toContain('Tradicional');
 });
 it('saves pitches and approach segments once and counts routes separately from pitches',()=>{
  const index=new CollectionIndex(items),definition={schemaVersion:1 as const,contract:'rockdb.collection.v1' as const,name:'Trad',places:['cliff'],filter:{type:'ALL' as const,children:[]}};
  expect(index.evaluate(definition).matches.map(m=>m.problemId)).toEqual(['route']);
  expect(index.scope(['cliff']).items.map(i=>i.id)).toContain('walk');
  expect(index.evaluate({...definition,filter:{type:'CLIMB_KIND',values:['PITCH']}}).matches.map(m=>m.problemId)).toEqual(['p1']);
 });
 it('prints the recorded sequence, gear, grade range and rappels with escaped source text',()=>{
  const html=ropedGuide(route,items,'en');
  expect(html).toContain('Pitch 1');expect(html).toContain('6b/6b+');expect(html).toContain('35 m');
  expect(html).toContain('Cams &lt;small&gt;');expect(html).toContain('Rappel');expect(html).toContain('Two stages');expect(html).toContain('Start walking segments');expect(html).toContain('walk');
  expect(ropedGuide(route,[route],'en')).not.toContain('Pitch 1');
 });

 it('attaches the exact reason to a provisional source conversion and not a verified pitch',()=>{
  const marked=node('route','ROUTE','cliff',{...route.details,gradeConversion:convertRouteGrade({system:'French',value:'6c'}),
    verification:{unverified:[{field:'grade',reason:'DOUBTFUL',sourceIds:['source'],since:'2026-12-05T00:00:00Z',note:'Another source reads a different value'}]}});
  const html=ropedGuide(marked,items,'en');
  expect(html).toContain('<p class="block indent"><b>Source grade:</b> 6c (French) <span class="reading-mark">Unverified · Read from the guide with doubts, not yet reviewed · Another source reads a different value</span></p>');
  expect(html).toContain('<div class="block heading indent"><h3>Pitch 1 · p1 · 6b/6b+</h3></div>');
  expect(html.match(/reading-mark/g)).toHaveLength(1);
  expect(ropedGuide({...marked,details:{...marked.details,verification:undefined}},items,'en')).not.toContain('reading-mark');
 });
});
