import {useEffect,useRef,useState} from 'react';
import {ExplorerMapAppearanceV1Schema,type ExplorerMapAppearanceV1} from '@topomare/rockdb-contracts';
import {DEFAULT_CONTAINER_BOUNDARY_COLORS} from '@topomare/rockexplorer/map/container-footprints';
import {catalogRequest} from './catalog-request.js';

export const CONTAINER_COLORS_CACHE_KEY='rockdb.shared-map-appearance.v1';
export function readContainerColorsCache(storage:Pick<Storage,'getItem'>|undefined):ExplorerMapAppearanceV1|undefined{
  try{return ExplorerMapAppearanceV1Schema.parse(JSON.parse(storage?.getItem(CONTAINER_COLORS_CACHE_KEY)??'null'));}catch{return undefined;}
}
function browserStorage(){try{return window.localStorage;}catch{return undefined;}}
export function useContainerColors(online:boolean){
  const [policy,setPolicy]=useState(()=>readContainerColorsCache(browserStorage()));
  const current=useRef(policy);
  useEffect(()=>{
    if(!online)return;
    let request:AbortController|undefined;
    const refresh=async()=>{
      request?.abort();const abort=new AbortController();request=abort;
      try{
        const result=ExplorerMapAppearanceV1Schema.parse(await catalogRequest('/v1/explorer/map-appearance',{signal:abort.signal}));
        if(abort.signal.aborted||current.current&&result.revision<current.current.revision)return;
        if(current.current?.revision!==result.revision){current.current=result;setPolicy(result);}
        try{browserStorage()?.setItem(CONTAINER_COLORS_CACHE_KEY,JSON.stringify(result));}catch{/* Optional offline cache. */}
      }catch{/* Keep the last observed shared palette when temporarily offline. */}
    };
    const visible=()=>{if(document.visibilityState==='visible')void refresh();};
    void refresh();const timer=window.setInterval(visible,60_000);
    window.addEventListener('focus',visible);document.addEventListener('visibilitychange',visible);
    return()=>{request?.abort();window.clearInterval(timer);window.removeEventListener('focus',visible);document.removeEventListener('visibilitychange',visible);};
  },[online]);
  return policy?.containerColors??DEFAULT_CONTAINER_BOUNDARY_COLORS;
}
