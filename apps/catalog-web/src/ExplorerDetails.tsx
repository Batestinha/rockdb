import {useEffect,useState} from 'react';
import {Alert,Button,Space,Tag,Typography} from 'antd';
import {CharacteristicTags} from '@topomare/rockexplorer';
import {CatalogCharacteristicV3Schema,ExplorerPageV1Schema,type ExplorerItemV1} from '@topomare/rockdb-contracts';
import {catalogRequest} from './catalog-request.js';
import {t} from './i18n.js';
export function ExplorerCharacteristics({item}:{item:ExplorerItemV1}){
 const parsed=CatalogCharacteristicV3Schema.array().max(32).safeParse(item.details.characteristics??[]);
 return <section aria-label={t('Characteristics')}><Typography.Title level={5}>{t('Characteristics')}</Typography.Title>
   {parsed.success?<CharacteristicTags values={parsed.data}/>:<Alert type="warning" message={t('Characteristics are temporarily unavailable.')}/>}
 </section>;
}
export function ExplorerRelated({item,onSelect,offlineItems}:{item:ExplorerItemV1;onSelect:(id:string)=>void;offlineItems?:readonly ExplorerItemV1[]|undefined}){
 const [items,setItems]=useState<ExplorerItemV1[]>([]),[error,setError]=useState(false),[retry,setRetry]=useState(0),[total,setTotal]=useState(0),[page,setPage]=useState(0);
 useEffect(()=>{setPage(0);setItems([]);setTotal(0);},[item.id]);
 useEffect(()=>{const controller=new AbortController();setError(false);
   if(offlineItems){const values=offlineItems.filter(i=>i.parentId===item.id||['PARKING','APPROACH'].includes(i.kind)&&i.rootIds.some(r=>item.rootIds.includes(r)));setItems(values);setTotal(values.length);return;}
   const query=new URLSearchParams({related:item.id,mode:'FLAT',limit:'100',offset:String(page*100)});
   void catalogRequest('/v1/explorer/items?'+query,{signal:controller.signal}).then(value=>{const result=ExplorerPageV1Schema.parse(value);
     if(!controller.signal.aborted){setItems(current=>page?[...new Map([...current,...result.items].map(i=>[i.id,i])).values()]:result.items);setTotal(result.total);}
   }).catch(()=>{if(!controller.signal.aborted)setError(true);});return()=>controller.abort();
 },[item.id,page,retry,offlineItems]);
 const problems=items.filter(i=>i.kind==='PROBLEM'),access=items.filter(i=>['PARKING','APPROACH'].includes(i.kind));
 return <>{problems.length?<section aria-label={t('Problems')}><Typography.Title level={5}>{t('Problems')}</Typography.Title><Space direction="vertical" style={{width:'100%'}}>
   {problems.map(problem=><article key={problem.id}><Button type="link" onClick={()=>onSelect(problem.id)}>{problem.name}</Button>{typeof problem.details.gradeValue==='string'?<Tag>{problem.details.gradeValue}</Tag>:null}
     <Typography.Paragraph style={{whiteSpace:'pre-wrap'}}>{problem.description||t('Not recorded')}</Typography.Paragraph><ExplorerCharacteristics item={problem}/></article>)}
 </Space></section>:null}
 {access.length?<section aria-label={t('Parking & approaches')}><Typography.Title level={5}>{t('Parking & approaches')}</Typography.Title>
   {access.map(place=><div key={place.id}><Tag>{t(place.kind==='PARKING'?'Parking':'Approach')}</Tag><Button type="link" onClick={()=>onSelect(place.id)}>{place.name}</Button></div>)}
 </section>:null}
 {items.length<total?<Button onClick={()=>setPage(p=>p+1)}>{t('More results')}</Button>:null}
 {error?<Alert type="warning" message={t('Related places are temporarily unavailable.')} action={<Button onClick={()=>setRetry(n=>n+1)}>{t('Retry')}</Button>}/>:null}</>;
}
