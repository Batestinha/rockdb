import {simplifyTrail} from '@topomare/rockexplorer/map/simplify-trail';
import {useEffect,useMemo,useState} from 'react';
import {type ExplorerTrail} from '@topomare/rockdb-contracts';
import {OUTDOOR_DIFFICULTIES,OUTDOOR_NEUTRAL} from '@topomare/rockexplorer/map/vocabulary';
import type {ThematicFeature} from '@topomare/rockexplorer/map/thematic-features';
import {loadExplorerAccess} from './explorer-access.js';
export function useExplorerTrails(bounds:readonly number[]|undefined,enabled:boolean,online:boolean,saved?:readonly ExplorerTrail[],zoom=14){
 const [records,setRecords]=useState<ExplorerTrail[]>([]),[error,setError]=useState(false),[limited,setLimited]=useState(false),[retry,setRetry]=useState(0);
 const bbox=bounds?.map(n=>n.toFixed(5)).join(',');
 useEffect(()=>{if(!online){setRecords([...(saved??[])]);setError(false);setLimited(false);return;}if(!enabled||!bbox)return;
   const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
   const load=async()=>{try{const result=await loadExplorerAccess('trails',bbox,controller.signal);
     if(!controller.signal.aborted){setRecords(result.records);setError(false);setLimited(result.limited);}
   }catch{if(!controller.signal.aborted)setError(true);}finally{if(!controller.signal.aborted)timer=setTimeout(()=>void load(),60000);}};
   timer=setTimeout(()=>void load(),180);return()=>{controller.abort();clearTimeout(timer);};
 },[bbox,enabled,online,saved,retry]);
 const features=useMemo<ThematicFeature[]>(()=>enabled?records.flatMap(record=>record.parts.map((part,index)=>({key:'rockdev-trail:'+record.id+':'+index,name:record.name,
   geometry:{type:'LineString',coordinates:simplifyTrail(part.coordinates,zoom)},difficulty:part.difficulty,authoredTrail:{trailId:record.id,name:record.name,notes:record.notes,revision:record.revision,difficulty:part.difficulty},
   color:OUTDOOR_DIFFICULTIES.find(d=>`T${d.grade}`===part.difficulty)?.color??OUTDOOR_NEUTRAL,lineWidth:3,opacity:1,highlight:false,stack:32,label:record.name,
 }))):[],[records,enabled,zoom]);
 return {features,error,limited,retry:()=>setRetry(v=>v+1)};
}
