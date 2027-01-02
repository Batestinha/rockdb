import {describe,it,expect} from 'vitest';
import {CollectionIndex,CollectionFilterSchema,CollectionDefinitionSchema,collectionApproachRatings,fontGradeRank,type CollectionFilter,type ExplorerItemV1} from '../src/index.js';
const source='11111111-1111-4111-8111-111111111111',id=(id:string)=>`rockdev:${source}:${id}`;
const node=(name:string,kind:string,parent:string|null,details:Record<string,unknown>={}):ExplorerItemV1=>({id:id(name),subjectId:name,source:'ROCKDEV',sourceId:source,parentId:parent?id(parent):null,kind,name,description:'',details,context:true,geometry:null,extent:null,revision:1,updatedAt:'2026-10-24T00:00:00.000Z',media:[],rootIds:[id('region')],provenance:{}});
const tag=(key:string,stars?:number)=>({key,resolution:'DIRECT',value:stars?{stars}:{}});
const region=node('region','REGION',null),sector=node('sector','SECTOR','region',{characteristics:[tag('TIDE_DEPENDENT')]}),boulder=node('boulder','BOULDER','sector');
const problem=node('problem','PROBLEM','boulder',{gradeValue:'7A',characteristics:[tag('LANDING',3)]});
const definition=(filter:CollectionFilter)=>CollectionDefinitionSchema.parse({schemaVersion:1,contract:'rockdb.collection.v1',name:'Field collection',places:[region.id,sector.id,boulder.id],filter});
describe('one collection filter for online, offline and guidebook editions',()=>{
 it('checks both French bounds on the same option and never restores a withheld grade',()=>{
   const route=node('route','ROUTE','sector',{gradeSystem:'French',gradeValue:'6c',
     routeContext:{noUnconditionalGrade:true,options:[{system:'French',value:'6a'},{system:'French',value:'7a'}]}});
   const index=new CollectionIndex([region,sector,route]);
   const range=(low:string,high:string,inclusive=true)=>index.match(route,{type:'GRADE',scale:'FRENCH',
     minimum:{value:low,inclusive},maximum:{value:high,inclusive}}).matches;
   expect(range('6a','6a')).toBe(true);
   expect(range('7a','7b')).toBe(true);
   expect(range('6a','7a',false)).toBe(false);
   expect(range('6b','6c')).toBe(false);
 });
 it('orders Font plus grades and respects exclusive lower and inclusive upper bounds',()=>{
   expect(fontGradeRank('6A+')).toBeGreaterThan(fontGradeRank('6A')!);expect(fontGradeRank('7A')).toBeGreaterThan(fontGradeRank('6C+')!);
   const records=['6A','6A+','6B','7A','8C','8C+'].map((grade,i)=>node('p'+i,'PROBLEM','boulder',{gradeValue:grade}));
   const index=new CollectionIndex([region,sector,boulder,...records,node('unknown','PROBLEM','boulder')]);
   expect(index.evaluate(definition({type:'GRADE',minimum:{value:'6A',inclusive:false}})).matches.map(m=>m.problemId)).toEqual(records.slice(1).map(p=>p.id));
   expect(index.evaluate(definition({type:'GRADE',minimum:{value:'7A',inclusive:true},maximum:{value:'8C',inclusive:true}})).matches.map(m=>m.problemId)).toEqual(records.slice(3,5).map(p=>p.id));
 });
 it('unions nested selected places without duplicate problems and keeps all descendants for offline use',()=>{
   const other=node('other','PROBLEM','boulder',{gradeValue:'5'}),index=new CollectionIndex([region,sector,boulder,problem,other]);
   const result=index.evaluate(definition({type:'GRADE',minimum:{value:'7A',inclusive:true}}));
   expect(result.problemCount).toBe(1);expect(result.items.map(i=>i.id)).toContain(other.id);expect(new Set(result.items.map(i=>i.id)).size).toBe(result.items.length);
 });
 it('treats an absent direct tide tag as no dependency and requires explicit ancestor predicates',()=>{
   const inherited=node('inherited','PROBLEM','boulder',{characteristics:[{...tag('TIDE_DEPENDENT'),resolution:'INHERITED'}]}),index=new CollectionIndex([region,sector,boulder,problem,inherited]);
   expect(index.match(problem,{type:'TAG',key:'TIDE_DEPENDENT',present:false}).matches).toBe(true);
   expect(index.match(inherited,{type:'TAG',key:'TIDE_DEPENDENT',present:false}).matches).toBe(true);
   expect(index.match(problem,{type:'ANCESTOR_TAG',kinds:['SECTOR'],criterion:{type:'TAG',key:'TIDE_DEPENDENT',present:true}}).matches).toBe(true);
   expect(index.match(inherited,{type:'TAG',key:'LANDING',present:true,stars:[3]}).matches).toBe(false);
 });
 it('requires the same linked approach across separate ALL branches and returns its identity',()=>{
   const short=node('short','APPROACH',null,{sectors:['sector'],distanceMetres:200,characteristics:[tag('APPROACH_SAFETY',1)]});
   const safe=node('safe','APPROACH',null,{sectors:['sector'],distanceMetres:3000,characteristics:[tag('APPROACH_SAFETY',3)]});
   const unrelated=node('unrelated','APPROACH',null,{sectors:['elsewhere'],distanceMetres:200,characteristics:[tag('APPROACH_SAFETY',3)]});
   const filter:CollectionFilter={type:'ALL',children:[{type:'APPROACH',where:{type:'RATING',field:'distance',stars:[3]}},{type:'APPROACH',where:{type:'RATING',field:'safety',stars:[3]}}]};
   expect(new CollectionIndex([region,sector,boulder,problem,short,safe,unrelated]).match(problem,filter).matches).toBe(false);
   const both={...safe,id:id('both'),details:{...safe.details,distanceMetres:200}};
   expect(new CollectionIndex([region,sector,boulder,problem,short,safe,both]).match(problem,filter)).toEqual({matches:true,approachIds:[both.id]});
 });
 it('uses valid manual distance and exposure ratings and ignores stale geometry assessments',()=>{
   const route=node('route','APPROACH',null,{distanceMetres:100,geometryRevision:4,distanceRating:{stars:1,geometryRevision:4},exposure:{rating:'MODERATE',geometryRevision:4}});
   expect(collectionApproachRatings(route)).toMatchObject({distance:1,safety:2,steepness:undefined});
   route.details.geometryRevision=5;expect(collectionApproachRatings(route)).toMatchObject({distance:3,safety:undefined});
 });
 it('combines ALL, ANY and NOT without making missing ratings match',()=>{
   const route=node('route','APPROACH',null,{sectors:['sector'],distanceMetres:100}),index=new CollectionIndex([region,sector,boulder,problem,route]);
   const filter:CollectionFilter={type:'ALL',children:[{type:'NOT',child:{type:'TAG',key:'HIGHBALL',present:true}},{type:'ANY',children:[{type:'TAG',key:'LANDING',present:true,stars:[3]},{type:'GRADE',minimum:{value:'8A',inclusive:true}}]}]};
   expect(index.match(problem,filter).matches).toBe(true);
   expect(index.match(problem,{type:'APPROACH',where:{type:'RATING',field:'steepness',stars:[3]}}).matches).toBe(false);
 });
 it('does not include unrelated access records just because publication roots are shared',()=>{
   const unrelated=node('unrelated','APPROACH',null,{sectors:['elsewhere']}),parking=node('parking','PARKING',null,{places:['elsewhere']});
   const items=new CollectionIndex([region,sector,boulder,problem,unrelated,parking]).scope([boulder.id]).items;
   expect(items.map(item=>item.id)).not.toContain(unrelated.id);expect(items.map(item=>item.id)).not.toContain(parking.id);
 });
 it('rejects oversized recursive filters before descending into them',()=>{
   let filter:CollectionFilter={type:'ALL',children:[]};for(let i=0;i<100;i++)filter={type:'NOT',child:filter};
   expect(CollectionFilterSchema.safeParse(filter).success).toBe(false);
 });
});
