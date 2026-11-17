import {ClimbingCatalogCharacteristicSchema as CatalogCharacteristicV3Schema} from '@topomare/rockexplorer/climbing/characteristics';
import {ProtectionStyleSchema} from '@topomare/rockexplorer/climbing/roped-model';
import {bouldersWithProblems,matchesProblemFilter} from './explorer-problem-filter.js';
import {explorerReference,explorerRelated} from '@topomare/rockexplorer/climbing/explorer';
import {useEffect,useState} from 'react';
import {Alert,Button,Space,Tag,Typography} from 'antd';
import {CharacteristicTags,ProblemDetails,AccessCard,AccessRatingTags,type AccessRating} from '@topomare/rockexplorer';
import {ExplorerPageV1Schema,type ExplorerItemV1} from '@topomare/rockdb-contracts';
import {catalogRequest} from './catalog-request.js';
import {loadSectorAccess} from './explorer-access-loader.js';
import {GradeSourceTag} from './ClimbCommunity.js';
import {t} from './i18n.js';
export function ExplorerCharacteristics({item}:{item:ExplorerItemV1}){
 const parsed=CatalogCharacteristicV3Schema.array().max(32).safeParse(item.details.characteristics??[]);
 return <section aria-label={t('Characteristics')}><Typography.Title level={5}>{t('Characteristics')}</Typography.Title>
   {parsed.success?<CharacteristicTags values={parsed.data}/>:<Alert type="warning" message={t('Characteristics are temporarily unavailable.')}/>}
 </section>;
}
export function useExplorerRelated(item:ExplorerItemV1|null,offlineItems?:readonly ExplorerItemV1[],hideEmptyBoulders=false,loadAccess=false){
 const [owner,setOwner]=useState<string>(),[items,setItems]=useState<ExplorerItemV1[]>([]),[error,setError]=useState(false),[retry,setRetry]=useState(0),[total,setTotal]=useState(0),[page,setPage]=useState(0);
 const [access,setAccess]=useState<{owner:string;items:ExplorerItemV1[];error:boolean}>();
 const accessOwner=accessContext(item);
 const needsAccess=loadAccess&&Boolean(accessOwner)&&!offlineItems;
 useEffect(()=>{if(!needsAccess||!accessOwner)return;const controller=new AbortController(),id=accessOwner.id;
   void loadSectorAccess(id,controller.signal).then(items=>{if(!controller.signal.aborted)setAccess({owner:id,items,error:false});})
     .catch(()=>{if(!controller.signal.aborted)setAccess({owner:id,items:[],error:true});});
   return()=>controller.abort();
 },[accessOwner?.id,needsAccess,retry]);
 useEffect(()=>{setPage(0);setItems([]);setTotal(0);},[item?.id,hideEmptyBoulders]);
 useEffect(()=>{const controller=new AbortController();setError(false);if(!item||['PARKING','APPROACH'].includes(item.kind)){setItems([]);setTotal(0);setOwner(item?.id);return;}
   const relatedId=['PROBLEM','PITCH'].includes(item.kind)?item.parentId??item.id:item.id;
   if(offlineItems){const parents=bouldersWithProblems(offlineItems),values=offlineItems.filter(i=>matchesProblemFilter(i,hideEmptyBoulders,parents)&&(
     explorerRelated(i,{id:relatedId,rootIds:item.rootIds,details:item.details})||loadAccess&&accessOwner&&['PARKING','APPROACH'].includes(i.kind)&&explorerRelated(i,{id:accessOwner.id,rootIds:item.rootIds})));
     setOwner(item.id);setItems(values);setTotal(values.length);return;}
   const query=new URLSearchParams({hideEmptyBoulders:String(hideEmptyBoulders),related:relatedId,mode:'FLAT',limit:'100',offset:String(page*100)});
   void catalogRequest('/v1/explorer/items?'+query,{signal:controller.signal}).then(value=>{const result=ExplorerPageV1Schema.parse(value);
     if(!controller.signal.aborted){setOwner(item.id);setItems(current=>page?[...new Map([...current,...result.items].map(i=>[i.id,i])).values()]:result.items);setTotal(result.total);}
   }).catch(()=>{if(!controller.signal.aborted)setError(true);});return()=>controller.abort();
 },[item?.id,page,retry,offlineItems,hideEmptyBoulders,loadAccess,accessOwner?.id]);
 const accessError=Boolean(needsAccess&&access&&access.owner===accessOwner?.id&&access.error);
 const related=owner===item?.id?items:[],accessItems=needsAccess&&access&&access.owner===accessOwner?.id?access.items:[];
 return {ready:owner===item?.id&&!error&&(!needsAccess||Boolean(access&&access.owner===accessOwner?.id&&!access.error)),items:[...new Map([...related,...accessItems].map(item=>[item.id,item])).values()],total:owner===item?.id?total:0,error:error||accessError,more:()=>setPage(p=>p+1),retry:()=>setRetry(n=>n+1)};
}
/** A rock or climb opens its known container's access directly, without
 * changing the selected object or assigning the container's facts to it. */
export function accessContext(item:ExplorerItemV1|null){
 if(!item)return undefined;
 if(['REGION','AREA','SECTOR'].includes(item.kind))return item;
 if(['BOULDER','CLIFF','CLIMBING_FACILITY','PROBLEM','ROUTE','PITCH'].includes(item.kind))
  return item.path?.filter(part=>['REGION','AREA','SECTOR'].includes(part.kind)).at(-1);
 return undefined;
}
export function ExplorerRelated({item,showAccess,items,total,error,more,retry,onSelect,onRoute,excludeClimbIds}:{item:ExplorerItemV1;showAccess:boolean;items:ExplorerItemV1[];total:number;error:boolean;more:()=>void;retry:()=>void;onSelect:(id:string)=>void;onRoute:(coordinate:[number,number])=>void;excludeClimbIds?:ReadonlySet<string>|undefined}){
 const parkingFor=(record:ExplorerItemV1)=>typeof record.details.parkingId==='string'?explorerReference(record,record.details.parkingId):undefined;
 const problems=showAccess?[]:items.filter(i=>['PROBLEM','ROUTE'].includes(i.kind)&&!excludeClimbIds?.has(i.id)),access=showAccess?items.filter(i=>['PARKING','APPROACH'].includes(i.kind)):[];
 const parkings=access.filter(i=>i.kind==='PARKING'),approaches=access.filter(i=>i.kind==='APPROACH');
 const approachCard=(record:ExplorerItemV1)=><AccessCard key={record.id} kind="approach" name={record.name} onOpen={()=>onSelect(record.id)}>
   {record.geometry?.type!=='LineString'?<Tag>{t('Route not mapped')}</Tag>:null}
   <CatalogApproachRatings item={record}/>{record.description?<p style={{whiteSpace:'pre-wrap'}}>{record.description}</p>:null}
 </AccessCard>;
 return <>{problems.length?<section aria-label={t('Climbs')}><Typography.Title level={5}>{t('Climbs')}</Typography.Title><Space direction="vertical" style={{width:'100%'}}>
   {problems.map(problem=>{const values=CatalogCharacteristicV3Schema.array().max(32).safeParse(problem.details.characteristics??[]);
    return <ProblemDetails key={problem.id} id={problem.id} name={problem.name} protectionStyle={problem.kind==='ROUTE'?ProtectionStyleSchema.safeParse(problem.details.protectionStyle).data??'UNKNOWN':undefined} onOpen={()=>onSelect(problem.id)}
      grade={typeof problem.details.gradeValue==='string'?problem.details.gradeValue:undefined} description={problem.description} references={items.filter(p=>['PROBLEM','ROUTE','PITCH'].includes(p.kind)).map(p=>({id:p.subjectId,name:p.name}))} onReference={id=>onSelect(explorerReference(item,id))} characteristics={values.success?values.data:[]} badges={<GradeSourceTag item={problem}/>}/>;})}
 </Space></section>:null}
 {access.length?<section aria-label={t('Parking and Approach')}><Typography.Title level={5}>{t('Parking and Approach')}{accessContext(item)?.id!==item.id&&accessContext(item)?.name?` · ${accessContext(item)!.name}`:''}</Typography.Title>
   {parkings.map(parking=><AccessCard key={parking.id} id={`access-parking-${parking.id}`} kind="parking" name={parking.name} onOpen={()=>onSelect(parking.id)}
     {...(parking.geometry?.type==='Point'?{onRoute:()=>onRoute(parking.geometry!.coordinates as [number,number])}:{})}>
     {parking.geometry?.type!=='Point'?<Tag>{t('Location not mapped')}</Tag>:null}<p style={{whiteSpace:'pre-wrap'}}>{parking.description}</p>
     {approaches.filter(a=>parkingFor(a)===parking.id).map(approachCard)}
   </AccessCard>)}
   {approaches.some(a=>!parkings.some(p=>p.id===parkingFor(a)))?<AccessCard kind="unassigned" name={t('No parking specified')}>
     {approaches.filter(a=>!parkings.some(p=>p.id===parkingFor(a))).map(approachCard)}
   </AccessCard>:null}
 </section>:null}
 {items.length<total?<Button onClick={more}>{t('More results')}</Button>:null}
 {error?<Alert type="warning" message={t('Related places are temporarily unavailable.')} action={<Button onClick={retry}>{t('Retry')}</Button>}/>:null}</>;
}

export function CatalogApproachRatings({item}:{item:ExplorerItemV1}){
 const estimate=item.details.sourceAccess as {minutes?:number|null;metres?:number|null}|undefined;
 const distance=typeof item.details.distanceMetres==='number'?item.details.distanceMetres:undefined;
 const revision=item.details.geometryRevision,over=item.details.distanceRating as {stars?:number;geometryRevision?:number}|null,exposure=item.details.exposure as {rating?:string;geometryRevision?:number}|null;
 const chars=CatalogCharacteristicV3Schema.array().max(32).safeParse(item.details.characteristics??[]);
 const steepness=chars.success?chars.data.find(c=>c.key==='APPROACH_STEEPNESS'):undefined;
 const stars=(value:unknown):1|2|3|undefined=>value===1||value===2||value===3?value:undefined;
 const manualDistance=over&&revision!==undefined&&over.geometryRevision===revision?stars(over.stars):undefined;
 const manualExposure=exposure&&revision!==undefined&&exposure.geometryRevision===revision?exposure.rating==='LOW'?3:exposure.rating==='MODERATE'?2:exposure.rating==='HIGH'?1:undefined:undefined;
 const values:AccessRating[]=[{label:t('Distance'),stars:manualDistance??(distance===undefined?undefined:distance<=500?3:distance<=2000?2:1),basis:manualDistance?'manual':distance===undefined?'unknown':'calculated'},
   {label:t('Exposure'),stars:manualExposure,basis:manualExposure?'manual':'unknown'},
   {label:t('Steepness'),stars:steepness&&'stars' in steepness.value?stars(steepness.value.stars):undefined,basis:steepness?'manual':'unknown'}];
 return <><AccessRatingTags values={values}/>{estimate?.minutes!=null?<p>{t('Source estimate')}: {estimate.minutes} min</p>:null}{estimate?.metres!=null?<p>{t('Source estimate')}: {estimate.metres} m</p>:null}{distance!==undefined?<Typography.Text type="secondary">{Math.round(distance)} m</Typography.Text>:null}</>;
}
