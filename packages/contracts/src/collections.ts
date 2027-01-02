import {z} from 'zod';
import {ApproachClassificationSchema} from '@topomare/rockexplorer/climbing/ingestion-preparation';
import {frenchRouteRank} from '@topomare/rockexplorer/climbing/route-grades';
import {ExplorerIdSchema,type ExplorerItemV1} from './explorer.js';
import {explorerReference} from '@topomare/rockexplorer/climbing/explorer';

export const FONT_GRADES=['1','2','3','3+','4','4+','5','5+',...['6','7','8','9'].flatMap(n=>['A','A+','B','B+','C','C+'].map(letter=>n+letter))] as const;
export function fontGradeRank(value:unknown):number|null{
  if(typeof value!=='string')return null;
  const normalized=value.trim().split('/')[0]!.toUpperCase().replace(/^(?:FONT|FB)\s*/u,'');
  const rank=(FONT_GRADES as readonly string[]).indexOf(normalized);return rank<0?null:rank;
}
const Grade=z.string().min(1).max(30);
const Stars=z.array(z.union([z.literal(1),z.literal(2),z.literal(3)])).min(1).max(3);
type Stars=Array<1|2|3>;
export type TagCriterion={type:'TAG';key:'LANDING'|'HIGHBALL'|'TIDE_DEPENDENT';present:boolean;stars?:Stars|undefined;minimumHeightMetres?:number|undefined};
export type ApproachCriterion=
  | {type:'ALL'|'ANY';children:ApproachCriterion[]}
  | {type:'NOT';child:ApproachCriterion}
  | {type:'RATING';field:'distance'|'steepness'|'safety';stars:Stars}
  | {type:'DISTANCE';minimumMetres?:number|undefined;maximumMetres?:number|undefined}
  | {type:'TEXT';value:string};
export type CollectionFilter=
  | {type:'ALL'|'ANY';children:CollectionFilter[]}
  | {type:'NOT';child:CollectionFilter}
  | TagCriterion
  | {type:'GRADE';scale?:'FONT'|'FRENCH'|undefined;minimum?:{value:string;inclusive:boolean}|undefined;maximum?:{value:string;inclusive:boolean}|undefined}
  | {type:'CLIMB_KIND';values:Array<'PROBLEM'|'ROUTE'|'PITCH'>}
  | {type:'PROTECTION';values:Array<'SPORT'|'TRAD'|'MIXED'|'UNKNOWN'>}
  | {type:'PITCH_COUNT';minimum?:number|undefined;maximum?:number|undefined}
  | {type:'TEXT';value:string}
  | {type:'SOURCE';values:Array<'ROCKDEV'|'CLIMBING_INGEST'|'ROCKEXPLORER'>}
  | {type:'PLACE';ids:string[]}
  | {type:'ANCESTOR_TAG';kinds:Array<'REGION'|'AREA'|'SECTOR'|'BOULDER'|'CLIFF'>;criterion:TagCriterion}
  | {type:'APPROACH';where:ApproachCriterion};
const tag=z.object({type:z.literal('TAG'),key:z.enum(['LANDING','HIGHBALL','TIDE_DEPENDENT']),present:z.boolean(),stars:Stars.optional(),minimumHeightMetres:z.number().positive().max(100).optional()}).strict();
const approach:z.ZodType<ApproachCriterion>=z.lazy(()=>z.union([
  z.object({type:z.enum(['ALL','ANY']),children:z.array(approach).max(512)}).strict(),
  z.object({type:z.literal('NOT'),child:approach}).strict(),
  z.object({type:z.literal('RATING'),field:z.enum(['distance','steepness','safety']),stars:Stars}).strict(),
  z.object({type:z.literal('DISTANCE'),minimumMetres:z.number().nonnegative().max(100000).optional(),maximumMetres:z.number().nonnegative().max(100000).optional()}).strict(),
  z.object({type:z.literal('TEXT'),value:z.string().trim().min(1).max(240)}).strict(),
]));
const filter:z.ZodType<CollectionFilter>=z.lazy(()=>z.union([
  z.object({type:z.enum(['ALL','ANY']),children:z.array(filter).max(512)}).strict(),
  z.object({type:z.literal('NOT'),child:filter}).strict(),tag,
  z.object({type:z.literal('GRADE'),scale:z.enum(['FONT','FRENCH']).optional(),minimum:z.object({value:Grade,inclusive:z.boolean()}).strict().optional(),maximum:z.object({value:Grade,inclusive:z.boolean()}).strict().optional()}).strict().refine(v=>{
    const rank=v.scale==='FRENCH'?(value:string)=>frenchRouteRank(value)??null:fontGradeRank;
    return (!v.minimum||rank(v.minimum.value)!==null)&&(!v.maximum||rank(v.maximum.value)!==null)&&(!v.minimum||!v.maximum||rank(v.minimum.value)!<=rank(v.maximum.value)!);
  },'Use an ordered grade range from the selected scale'),
  z.object({type:z.literal('CLIMB_KIND'),values:z.array(z.enum(['PROBLEM','ROUTE','PITCH'])).min(1).max(3)}).strict(),
  z.object({type:z.literal('PROTECTION'),values:z.array(z.enum(['SPORT','TRAD','MIXED','UNKNOWN'])).min(1).max(4)}).strict(),
  z.object({type:z.literal('PITCH_COUNT'),minimum:z.number().int().min(1).max(100).optional(),maximum:z.number().int().min(1).max(100).optional()}).strict().refine(v=>v.minimum===undefined||v.maximum===undefined||v.minimum<=v.maximum,'Pitch count range is reversed'),
  z.object({type:z.literal('TEXT'),value:z.string().trim().min(1).max(240)}).strict(),
  z.object({type:z.literal('SOURCE'),values:z.array(z.enum(['ROCKDEV','CLIMBING_INGEST','ROCKEXPLORER'])).min(1).max(3)}).strict(),
  z.object({type:z.literal('PLACE'),ids:z.array(ExplorerIdSchema).min(1).max(1000)}).strict(),
  z.object({type:z.literal('ANCESTOR_TAG'),kinds:z.array(z.enum(['REGION','AREA','SECTOR','BOULDER','CLIFF'])).min(1).max(5),criterion:tag}).strict(),
  z.object({type:z.literal('APPROACH'),where:approach}).strict(),
]));
function boundedTree(value:unknown,context:z.RefinementCtx){
  const pending=[{value,depth:0}],seen=new Set<object>();let count=0;
  while(pending.length){const entry=pending.pop()!;if(++count>512||entry.depth>16){context.addIssue({code:'custom',message:'Filter is too large or deeply nested'});return z.NEVER;}
    if(!entry.value||typeof entry.value!=='object')continue;
    if(seen.has(entry.value)){context.addIssue({code:'custom',message:'Filter contains a repeated or cyclic object'});return z.NEVER;}seen.add(entry.value);
    const node=entry.value as Record<string,unknown>;
    for(const child of [...(Array.isArray(node.children)?node.children:[]),...('child' in node?[node.child]:[]),...('where' in node?[node.where]:[])])pending.push({value:child,depth:entry.depth+1});
  }return value;
}
export const CollectionFilterSchema=z.preprocess(boundedTree,filter);
export const CollectionDefinitionSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('rockdb.collection.v1'),name:z.string().trim().min(1).max(160),
  places:z.array(ExplorerIdSchema).min(1).max(1000).refine(ids=>new Set(ids).size===ids.length,'Selected places must be unique'),filter:CollectionFilterSchema}).strict();
export type CollectionDefinition=z.infer<typeof CollectionDefinitionSchema>;
export const CollectionRecordSchema=z.object({id:z.string().uuid(),definition:CollectionDefinitionSchema,version:z.number().int().positive(),createdAt:z.string(),updatedAt:z.string()}).strict();
export type CollectionRecord=z.infer<typeof CollectionRecordSchema>;

const object=(v:unknown):Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const strings=(v:unknown):string[]=>Array.isArray(v)?v.filter((v):v is string=>typeof v==='string'):[];
const star=(v:unknown):1|2|3|undefined=>v===1||v===2||v===3?v:undefined;
const identity=(item:ExplorerItemV1,id:string)=>item.provenance.owner==='ROCKEXPLORER'||id.includes(':')?id:explorerReference(item,id);
export function directCharacteristics(item:ExplorerItemV1){
  const result=new Map<string,Record<string,unknown>>();
  for(const raw of Array.isArray(item.details.characteristics)?item.details.characteristics:[]){const c=object(raw);
    if(typeof c.key!=='string'||c.resolution==='INHERITED'||c.status!==undefined&&c.status!=='ACTIVE'||
      c.geometryRevision!==undefined&&c.geometryRevision!==item.details.geometryRevision)continue;
    result.set(c.key,object(c.value));
  }return result;
}
export function collectionApproachRatings(item:ExplorerItemV1){
  const values=directCharacteristics(item),revision=item.details.geometryRevision,manual=object(item.details.distanceRating),exposure=object(item.details.exposure);
  const prepared=ApproachClassificationSchema.safeParse(item.details.classification);
  if(prepared.success){const c=prepared.data;return {distance:c.distance.stars??undefined,
    steepness:star(({GENTLE:3,MODERATE:2,STEEP:1,UNKNOWN:undefined})[c.steepness.rating]),
    safety:star(values.get('APPROACH_SAFETY')?.stars),distanceMetres:c.distance.metres??undefined};}
  const distance=typeof item.details.distanceMetres==='number'&&Number.isFinite(item.details.distanceMetres)&&item.details.distanceMetres>0?item.details.distanceMetres:undefined;
  const override=revision!==undefined&&manual.geometryRevision===revision?star(manual.stars):undefined;
  const exposureStars=revision!==undefined&&exposure.geometryRevision===revision?exposure.rating==='LOW'?3:exposure.rating==='MODERATE'?2:exposure.rating==='HIGH'?1:undefined:undefined;
  return {distance:override??(distance===undefined?undefined:distance<=500?3:distance<=2000?2:1),steepness:star(values.get('APPROACH_STEEPNESS')?.stars),safety:star(values.get('APPROACH_SAFETY')?.stars)??exposureStars,distanceMetres:distance};
}
function matchesTag(item:ExplorerItemV1,criterion:TagCriterion){
  const value=directCharacteristics(item).get(criterion.key);
  if(!criterion.present)return !value;
  if(!value)return false;
  if(criterion.stars&&!criterion.stars.includes(star(value.stars)!))return false;
  if(criterion.minimumHeightMetres!==undefined&&(typeof value.heightMetres!=='number'||value.heightMetres<criterion.minimumHeightMetres))return false;
  return true;
}
function matchesApproach(item:ExplorerItemV1,criterion:ApproachCriterion):boolean{
  if(criterion.type==='ALL')return criterion.children.every(child=>matchesApproach(item,child));
  if(criterion.type==='ANY')return criterion.children.some(child=>matchesApproach(item,child));
  if(criterion.type==='NOT')return !matchesApproach(item,criterion.child);
  if(criterion.type==='TEXT')return `${item.name} ${item.description}`.toLocaleLowerCase('en').includes(criterion.value.toLocaleLowerCase('en'));
  const ratings=collectionApproachRatings(item);
  if(criterion.type==='RATING')return criterion.stars.includes(ratings[criterion.field]!);
  if(criterion.type==='DISTANCE')return ratings.distanceMetres!==undefined&&(criterion.minimumMetres===undefined||ratings.distanceMetres>=criterion.minimumMetres)&&(criterion.maximumMetres===undefined||ratings.distanceMetres<=criterion.maximumMetres);
  return false;
}
type Match={matches:boolean;approachIds?:string[]};
export class CollectionIndex{
  readonly items:ReadonlyMap<string,ExplorerItemV1>;
  private readonly children=new Map<string,ExplorerItemV1[]>();
  private readonly approaches=new Map<string,ExplorerItemV1[]>();
  constructor(items:readonly ExplorerItemV1[]){
    this.items=new Map(items.map(item=>[item.id,item]));
    for(const item of this.items.values()){
      if(item.parentId){const children=this.children.get(item.parentId)??[];children.push(item);this.children.set(item.parentId,children);}
      if(item.kind==='APPROACH')for(const owner of new Set([...strings(item.details.sectors).map(id=>identity(item,id)),...(item.parentId?[item.parentId]:[])])){
        const list=this.approaches.get(owner)??[];list.push(item);this.approaches.set(owner,list);
      }
    }
  }
  ancestors(item:ExplorerItemV1){const found:ExplorerItemV1[]=[],seen=new Set([item.id]);let id=item.parentId;
    while(id&&!seen.has(id)&&found.length<35){seen.add(id);const parent=this.items.get(id);if(!parent)break;found.push(parent);id=parent.parentId;}return found;
  }
  linkedApproaches(item:ExplorerItemV1){return [...new Map([item,...this.ancestors(item)].flatMap(owner=>this.approaches.get(owner.id)??[]).map(route=>[route.id,route])).values()];}
  descendants(ids:readonly string[]){const found=new Set<string>(),pending=[...ids];while(pending.length){const id=pending.pop()!;if(found.has(id)||!this.items.has(id))continue;found.add(id);for(const child of this.children.get(id)??[])pending.push(child.id);const route=object(this.items.get(id)!.details.route);for(const pitch of strings(route.pitchIds))pending.push(pitch);}return found;}
  /** Only explicit ownership links add access context; publication roots and proximity never do. */
  scope(ids:readonly string[]){
    const descendants=this.descendants(ids),selected=new Set(descendants);
    for(const id of descendants){const item=this.items.get(id)!;for(const ancestor of this.ancestors(item))selected.add(ancestor.id);}
    for(const id of [...selected]){const structure=object(this.items.get(id)?.details.route),segments=[...strings(structure.startSegmentIds),...(Array.isArray(structure.descents)?structure.descents:[]).flatMap(d=>(Array.isArray(object(d).steps)?object(d).steps as unknown[]:[]).flatMap(s=>object(s).kind==='WALK'?strings(object(s).segmentIds):[]))];for(const segment of segments)if(this.items.has(segment))selected.add(segment);}
    const routes=[...this.items.values()].filter(item=>item.kind==='APPROACH'&&[...strings(item.details.sectors).map(id=>identity(item,id)),...(item.parentId?[item.parentId]:[])].some(id=>selected.has(id)));
    for(const route of routes){selected.add(route.id);if(typeof route.details.parkingId==='string'){const id=identity(route,route.details.parkingId);if(this.items.has(id))selected.add(id);}}
    for(const item of this.items.values())if(item.kind==='PARKING'&&[...strings(item.details.places).map(id=>identity(item,id)),...(item.parentId?[item.parentId]:[])].some(id=>selected.has(id)))selected.add(item.id);
    return {descendantIds:descendants,items:[...this.items.values()].filter(item=>selected.has(item.id))};
  }
  match(item:ExplorerItemV1,filter:CollectionFilter):Match{
    if(filter.type==='ALL'){
      let witness:Set<string>|undefined;
      for(const child of filter.children){const result=this.match(item,child);if(!result.matches)return {matches:false};
        if(result.approachIds){const ids=new Set(result.approachIds);witness=witness?new Set([...witness].filter(id=>ids.has(id))):ids;if(!witness.size)return {matches:false};}}
      return {matches:true,...(witness?{approachIds:[...witness]}:{})};
    }
    if(filter.type==='ANY'){
      const results=filter.children.map(child=>this.match(item,child)).filter(result=>result.matches);
      if(!results.length)return {matches:false};if(results.some(result=>result.approachIds===undefined))return {matches:true};
      return {matches:true,approachIds:[...new Set(results.flatMap(result=>result.approachIds!))]};
    }
    if(filter.type==='NOT')return {matches:!this.match(item,filter.child).matches};
    if(filter.type==='TAG')return {matches:matchesTag(item,filter)};
    if(filter.type==='ANCESTOR_TAG')return {matches:this.ancestors(item).some(parent=>filter.kinds.includes(parent.kind as typeof filter.kinds[number])&&matchesTag(parent,filter.criterion))};
    if(filter.type==='TEXT')return {matches:`${item.name} ${item.description}`.toLocaleLowerCase('en').includes(filter.value.toLocaleLowerCase('en'))};
    if(filter.type==='SOURCE')return {matches:filter.values.includes(item.source)||filter.values.includes('CLIMBING_INGEST')&&object(item.details.sourceBinding).sourceSystem==='CLIMBING_INGEST'};
    if(filter.type==='PLACE')return {matches:[item,...this.ancestors(item)].some(parent=>filter.ids.includes(parent.id))};
    if(filter.type==='CLIMB_KIND')return {matches:filter.values.includes(item.kind as 'PROBLEM'|'ROUTE'|'PITCH')};
    if(filter.type==='PROTECTION')return {matches:filter.values.includes(item.details.protectionStyle as 'SPORT'|'TRAD'|'MIXED'|'UNKNOWN')};
    if(filter.type==='PITCH_COUNT'){const n=item.details.pitchCount;return {matches:typeof n==='number'&&(filter.minimum===undefined||n>=filter.minimum)&&(filter.maximum===undefined||n<=filter.maximum)};}
    if(filter.type==='GRADE'){
      const rank=filter.scale==='FRENCH'?(value:unknown)=>typeof value==='string'?frenchRouteRank(value)??null:null:fontGradeRank;
      const lower=filter.minimum?rank(filter.minimum.value):null,upper=filter.maximum?rank(filter.maximum.value):null;
      const within=(grade:number|null)=>grade!==null&&
        (lower===null||(filter.minimum!.inclusive?grade>=lower:grade>lower))&&
        (upper===null||(filter.maximum!.inclusive?grade<=upper:grade<upper));
      const system=item.details.gradeSystem;
      const grade=rank(item.details.gradeValue??item.details.grade);
      if(filter.scale==='FRENCH'){
        if(!['ROUTE','PITCH'].includes(item.kind))return {matches:false};
        const context=object(item.details.routeContext);
        const general=context.noUnconditionalGrade!==true&&String(system).toUpperCase()==='FRENCH'&&within(grade);
        return {matches:general||Array.isArray(context.options)&&context.options.some(option=>
          object(option).system==='French'&&within(rank(object(option).value)))};
      }
      return {matches:item.kind==='PROBLEM'&&(system==null||['FONT','FONTAINEBLEAU','FB'].includes(String(system).toUpperCase()))&&within(grade)};
    }
    if(filter.type==='APPROACH'){const ids=this.linkedApproaches(item).filter(route=>matchesApproach(route,filter.where)).map(route=>route.id);return {matches:ids.length>0,approachIds:ids};}
    return {matches:false};
  }
  evaluate(definition:CollectionDefinition){
    const requestsPitch=(filter:CollectionFilter):boolean=>filter.type==='CLIMB_KIND'?filter.values.includes('PITCH'):filter.type==='ALL'||filter.type==='ANY'?filter.children.some(requestsPitch):false;
    const kinds=requestsPitch(definition.filter)?['PROBLEM','ROUTE','PITCH']:['PROBLEM','ROUTE'];
    const scope=this.scope(definition.places),matches=scope.items.filter(item=>kinds.includes(item.kind)&&scope.descendantIds.has(item.id)).flatMap(item=>{const result=this.match(item,definition.filter);return result.matches?[{problemId:item.id,approachIds:result.approachIds??[]}]:[];});
    return {...scope,matches,problemCount:matches.length};
  }
}

export type CollectionChunk={ordinal:number;sha256:string;byteSize:number;itemCount:number};
export type CollectionEditionManifest={schemaVersion:1;contract:'rockdb.collection-edition.v1';id:string;definition:CollectionDefinition;createdAt:string;revision:string;
  chunks:CollectionChunk[];itemCount:number;problemCount:number;matches:Array<{problemId:string;approachIds:string[]}>;
  coverageParts:Array<[number,number,number,number]>;media:Array<{sha256:string;byteSize:number;mimeType:string}>;byteSize:number};
export type CollectionEdition={id:string;collectionId:string;state:'QUEUED'|'BUILDING'|'READY'|'FAILED'|'CANCELLED';progress:number;error:string|null;createdAt:string;manifest:CollectionEditionManifest|null};
export type GuidebookMapStyle='VECTOR'|'IMAGERY';
/** One map drawn from RockDB's own style for a printed guidebook. */
export type GuidebookMapRender={bounds:[number,number,number,number];width:number;height:number;pixelRatio:number;padding:number;mapStyle:GuidebookMapStyle;manifest:unknown;timeoutMs:number;
 colors?:{REGION:string;AREA:string;SECTOR:string};
 footprints:{id:string;name:string;kind:string;geometry:GeoJSON.Polygon|GeoJSON.MultiPolygon;active:boolean;faded:boolean}[];
 lines:{id:string;name:string;coordinates:[number,number][];connectorRanges:unknown;unverifiedRanges?:unknown;preferred:boolean}[];
 parkings:{name:string;coordinate:[number,number]}[];markers:{label?:string;coordinate:[number,number]}[]};
export type GuidebookJob={id:string;editionId:string;format:'A4'|'A5'|'BOTH';mapStyle:GuidebookMapStyle;language:'en'|'pt';state:CollectionEdition['state'];progress:number;error:string|null;createdAt:string};
/** Separate places stay separate: never download the rectangle between distant selections. */
export function collectionCoverage(index:CollectionIndex,places:string[]):Array<[number,number,number,number]>{
  const bounds=(geometry:unknown):[number,number,number,number]|null=>{
    const coordinates=object(geometry).coordinates,pending=[coordinates];let west=180,south=90,east=-180,north=-90;
    while(pending.length){const point=pending.pop();if(!Array.isArray(point))continue;
      if(point.length>=2&&typeof point[0]==='number'&&typeof point[1]==='number'&&Number.isFinite(point[0])&&Number.isFinite(point[1])){west=Math.min(west,point[0]);east=Math.max(east,point[0]);south=Math.min(south,point[1]);north=Math.max(north,point[1]);}else pending.push(...point);}
    return west<=east&&south<=north?[west,south,east,north]:null;
  };
  const roots=places.filter(id=>{const item=index.items.get(id);return item&&!index.ancestors(item).some(a=>places.includes(a.id));});
  return roots.flatMap(id=>{const root=index.items.get(id)!,own=bounds(root.extent??root.geometry);
    const boxes=own?[own]:[...index.descendants([id])].flatMap(id=>{const item=index.items.get(id)!,b=bounds(item.extent??item.geometry);return b?[b]:[];});
    if(!boxes.length)return [];
    const west=Math.min(...boxes.map(b=>b[0])),south=Math.min(...boxes.map(b=>b[1])),east=Math.max(...boxes.map(b=>b[2])),north=Math.max(...boxes.map(b=>b[3]));
    return [[Math.max(-180,west-0.002),Math.max(-85,south-0.002),Math.min(180,east+0.002),Math.min(85,north+0.002)] as [number,number,number,number]];});
}
