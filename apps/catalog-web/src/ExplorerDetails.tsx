import {bouldersWithProblems,matchesProblemFilter} from './explorer-problem-filter.js';
import {explorerRelated} from '@topomare/rockexplorer/climbing/explorer';
import {useEffect,useState} from 'react';
import {ExplorerPageV1Schema,type ExplorerItemV1} from '@topomare/rockdb-contracts';
import {catalogRequest} from './catalog-request.js';
import {loadSectorAccess} from './explorer-access-loader.js';
// The related items and access a selected place's panel shows. Their cards are core's (RecordDetails, AccessCard); the
// earlier app-owned ExplorerRelated, ExplorerCharacteristics and CatalogApproachRatings were rendered by nothing (11-20).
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
