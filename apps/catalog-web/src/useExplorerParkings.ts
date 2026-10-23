import {useEffect,useState} from 'react';
import {type ExplorerParking} from '@topomare/rockdb-contracts';
import {loadExplorerAccess} from './explorer-access.js';
export function useExplorerParkings(bounds:readonly number[]|undefined,enabled:boolean,online:boolean,saved?:readonly ExplorerParking[]){
 const [records,setRecords]=useState<ExplorerParking[]>([]),[error,setError]=useState(false),[limited,setLimited]=useState(false),[retry,setRetry]=useState(0);
 const bbox=bounds?.map(n=>n.toFixed(5)).join(',');
 useEffect(()=>{if(!online){setRecords([...(saved??[])]);setError(false);setLimited(false);return;}if(!enabled||!bbox)return;
   const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
   const load=async()=>{try{const result=await loadExplorerAccess('parkings',bbox,controller.signal);
     if(!controller.signal.aborted){setRecords(result.records);setError(false);setLimited(result.limited);}
   }catch{if(!controller.signal.aborted)setError(true);}finally{if(!controller.signal.aborted)timer=setTimeout(()=>void load(),60000);}};
   timer=setTimeout(()=>void load(),180);return()=>{controller.abort();clearTimeout(timer);};
 },[bbox,enabled,online,saved,retry]);
 return {records,error,limited,retry:()=>setRetry(v=>v+1)};
}
