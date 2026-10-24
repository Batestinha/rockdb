import {bouldersWithProblems,matchesProblemFilter} from './explorer-problem-filter.js';
import {catalogAccess} from './catalog-access.js';
import {useEffect,useState} from 'react';
import {Alert,Button,Space,Tag,Typography} from 'antd';
import {CharacteristicTags,ProblemDetails} from '@topomare/rockexplorer';
import {CatalogCharacteristicV3Schema,ExplorerPageV1Schema,type ExplorerItemV1} from '@topomare/rockdb-contracts';
import {catalogRequest} from './catalog-request.js';
import {t} from './i18n.js';
export function ExplorerCharacteristics({item}:{item:ExplorerItemV1}){
 const parsed=CatalogCharacteristicV3Schema.array().max(32).safeParse(item.details.characteristics??[]);
 return <section aria-label={t('Characteristics')}><Typography.Title level={5}>{t('Characteristics')}</Typography.Title>
   {parsed.success?<CharacteristicTags values={parsed.data}/>:<Alert type="warning" message={t('Characteristics are temporarily unavailable.')}/>}
 </section>;
}
export function useExplorerRelated(item:ExplorerItemV1|null,offlineItems?:readonly ExplorerItemV1[],hideEmptyBoulders=false){
 const [owner,setOwner]=useState<string>(),[items,setItems]=useState<ExplorerItemV1[]>([]),[error,setError]=useState(false),[retry,setRetry]=useState(0),[total,setTotal]=useState(0),[page,setPage]=useState(0);
 useEffect(()=>{setPage(0);setItems([]);setTotal(0);},[item?.id,hideEmptyBoulders]);
 useEffect(()=>{const controller=new AbortController();setError(false);if(!item||['PARKING','APPROACH'].includes(item.kind)){setItems([]);setTotal(0);setOwner(item?.id);return;}
   const relatedId=item.kind==='PROBLEM'?item.parentId??item.id:item.id;
   if(offlineItems){const parents=bouldersWithProblems(offlineItems),values=offlineItems.filter(i=>matchesProblemFilter(i,hideEmptyBoulders,parents)&&(i.parentId===relatedId||['PARKING','APPROACH'].includes(i.kind)&&i.rootIds.some(r=>item.rootIds.includes(r))));setOwner(item.id);setItems(values);setTotal(values.length);return;}
   const query=new URLSearchParams({hideEmptyBoulders:String(hideEmptyBoulders),related:relatedId,mode:'FLAT',limit:'100',offset:String(page*100)});
   void catalogRequest('/v1/explorer/items?'+query,{signal:controller.signal}).then(value=>{const result=ExplorerPageV1Schema.parse(value);
     if(!controller.signal.aborted){setOwner(item.id);setItems(current=>page?[...new Map([...current,...result.items].map(i=>[i.id,i])).values()]:result.items);setTotal(result.total);}
   }).catch(()=>{if(!controller.signal.aborted)setError(true);});return()=>controller.abort();
 },[item?.id,page,retry,offlineItems,hideEmptyBoulders]);
 return {items:owner===item?.id?items:[],total:owner===item?.id?total:0,error,more:()=>setPage(p=>p+1),retry:()=>setRetry(n=>n+1)};
}
export function ExplorerRelated({item,showAccess,items,total,error,more,retry,onSelect}:{item:ExplorerItemV1;showAccess:boolean;items:ExplorerItemV1[];total:number;error:boolean;more:()=>void;retry:()=>void;onSelect:(id:string)=>void}){
 const data=catalogAccess(items,item),accessIds=new Set([...data.parkings,...data.lines].map(p=>p.id));
 const problems=showAccess?[]:items.filter(i=>i.kind==='PROBLEM'),access=showAccess?items.filter(i=>accessIds.has(i.id)):[];
 return <>{problems.length?<section aria-label={t('Problems')}><Typography.Title level={5}>{t('Problems')}</Typography.Title><Space direction="vertical" style={{width:'100%'}}>
   {problems.map(problem=>{const values=CatalogCharacteristicV3Schema.array().max(32).safeParse(problem.details.characteristics??[]);
    return <ProblemDetails key={problem.id} id={problem.id} name={problem.name} onOpen={()=>onSelect(problem.id)}
      grade={typeof problem.details.gradeValue==='string'?problem.details.gradeValue:undefined} description={problem.description} references={items.filter(p=>p.kind==='PROBLEM').map(p=>({id:p.subjectId,name:p.name}))} onReference={id=>onSelect(`rockdev:${item.sourceId}:${id}`)} characteristics={values.success?values.data:[]}/>;})}
 </Space></section>:null}
 {access.length?<section aria-label={t('Parking & approaches')}><Typography.Title level={5}>{t('Parking & approaches')}</Typography.Title>
   {access.map(place=><div key={place.id}><Tag>{t(place.kind==='PARKING'?'Parking':'Approach')}</Tag><Button type="link" onClick={()=>onSelect(place.id)}>{place.name}</Button></div>)}
 </section>:null}
 {items.length<total?<Button onClick={more}>{t('More results')}</Button>:null}
 {error?<Alert type="warning" message={t('Related places are temporarily unavailable.')} action={<Button onClick={retry}>{t('Retry')}</Button>}/>:null}</>;
}
